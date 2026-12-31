import type {
  Action,
  AudioOption,
  AudioPref,
  AudioTrackOption,
  Channel,
  ManifestAudio,
  ManifestClosedCaption,
  ManifestSubtitle,
  SubtitleOption,
  SubtitlePref,
  SubtitleTrackOption,
  TranslationLanguageOption,
  VodPlayback,
} from '../types';
import { StorageService } from '../services/storage-service';
import {
  HlsSubtitles,
  isPermanentSubtitleFailure,
  type HlsSubtitlesOptions,
} from '../services/hls-subtitles';
import { DashSubtitles } from '../services/dash-subtitles';
import { isLunaAvailable, lunaRequest } from '../services/luna';
import {
  audioLabel,
  audioLanguageKey,
  chooseAudioIndex,
  isPrefMatch,
  mapLunaAudio,
  mergeManifestNames,
  nativeAudioOptions,
} from '../utils/audio-tracks';
import {
  chooseSubtitleIndex,
  clampSubtitleOffset,
  closedCaptionLabel,
  formatSubtitleOffset,
  isSubtitlePrefMatch,
  languageKey,
  languageName,
  manifestSubtitleOptions,
  shiftForeignTrack,
  subtitleLabel,
} from '../utils/subtitle-tracks';
import { playbackPreferenceKey } from '../utils/channel';
import { createLogger } from '../utils/logger';
import { isWebOS } from '../utils/platform';
import { t } from '../i18n';
import { showToast } from './toast';
import type { PipelineManifest, PlayerPipeline } from './player-pipeline';

const log = createLogger('Player');

// Picker sentinel for the in-band CEA-608/708 toggle. -1 is the synthetic "Off"
// row; -2 is the single closed-caption entry, drawn by the native compositor via
// setSubtitleEnable (channel selection is impossible — selectTrack decode-freezes).
const CC_SUBTITLE_INDEX = -2;

interface PlayerTracksOptions {
  getVideoElement: () => HTMLVideoElement | null;
  getChannel: () => Channel | null;
  getVod: () => VodPlayback | null;
  isHidden?: () => boolean;
  playbackLabel: () => string;
  // The pick changed without a user action, e.g. a reset to Off.
  onChanged?: () => void;
}

export class PlayerTracks {
  private manifestAudio: ManifestAudio[] = []; // real track names parsed from the HLS master (webOS)
  private manifestSubtitles: ManifestSubtitle[] = []; // subtitle names parsed from the stream manifest (webOS)
  private manifestClosedCaptions: ManifestClosedCaption[] = []; // CEA-608/708 declared in the HLS master (webOS)
  private ccEnabled = false; // live state of the native caption compositor (setSubtitleEnable)
  private ccPending: boolean | null = null;
  private ccRequestSeq = 0;
  private ccMediaId = ''; // the pipeline ccEnabled/ccPending describe
  private ccRefusedMediaId = ''; // Luna pipeline that refused an enable; only a user pick retries it
  private selfRenderIndex = -1; // manifest subtitle rendition currently self-rendered (-1 = off)
  private masterUrl = ''; // HLS master URL of the active stream, for re-pointing self-render
  private masterText: string | undefined; // the master as the bundled service read it, if it did
  // One subtitles.luna.unavailable event per load, plus one when a permanent reason follows.
  private lunaSubsReported: 'none' | 'transient' | 'permanent' = 'none';
  private manifestSettled = false; // this load's master playlist was parsed or failed
  private lunaAudioReported = false; // one audio.luna.tracks decision per load
  private lunaAudioPicked = false; // the user switched Luna audio this load
  private lunaAudioSeq = 0;
  private unavailableSubs = new Set<number>(); // renditions Luna can never self-render this load
  private subtitlePick: 'saved' | 'forced' | 'user' = 'user';
  private subs = new HlsSubtitles(); // self-rendered subtitles on the webOS native path
  private dashSubs = new DashSubtitles(); // self-rendered DASH WebVTT on the native path
  private subtitleOffsetS = 0; // per-stream subtitle timing offset (seconds; + = later)

  constructor(
    private pipeline: PlayerPipeline,
    private options: PlayerTracksOptions,
  ) {}

  // `reload` reloads the same item (e.g. a quality change) rather than opening it.
  resetForLoad(_reload = false): void {
    this.manifestAudio = [];
    this.manifestSubtitles = [];
    this.manifestClosedCaptions = [];
    this.ccEnabled = false; // fresh pipeline — captions start off (608 doesn't auto-draw)
    this.ccPending = null;
    this.ccRequestSeq++;
    this.ccMediaId = '';
    this.ccRefusedMediaId = '';
    this.selfRenderIndex = -1;
    this.masterUrl = '';
    this.masterText = undefined;
    this.lunaSubsReported = 'none';
    this.manifestSettled = false;
    this.lunaAudioReported = false;
    this.lunaAudioPicked = false;
    this.lunaAudioSeq++;
    this.unavailableSubs.clear();
    this.subs.stop();
    this.dashSubs.stop();
  }

  applyManifest(manifest: PipelineManifest): void {
    this.manifestAudio = manifest.audio;
    this.manifestSubtitles = manifest.subtitles;
    this.manifestClosedCaptions = manifest.closedCaptions;
    this.masterUrl = manifest.masterUrl;
    this.masterText = manifest.masterText;
    this.manifestSettled = true;
    if (this.pipeline.isLunaActive()) this.applyLunaAudioSelection();
    else if (manifest.audio.length) this.applyNativeAudioSelection();
    // Off unless FORCED or a saved pick (spec-correct — see applySelfRenderSelection).
    if (manifest.subtitles.length) this.applySelfRenderSelection();
    // Re-apply a saved CC choice now the manifest confirms captions exist.
    if (manifest.closedCaptions.length) this.applyNativeSubtitleSelection();
  }

  suspend(): void {
    this.subs.stop();
    this.dashSubs.stop();
  }

  stop(): void {
    this.subs.stop();
    this.dashSubs.stop();
  }

  handleAction(_action: Action): boolean {
    return false;
  }

  isSubtitleSearchOpen(): boolean {
    return false;
  }

  // Whether one of the app's own subtitle renderers created this track.
  ownsTextTrack(track: TextTrack): boolean {
    return this.subs.owns(track) || this.dashSubs.owns(track);
  }

  // In-container text tracks, without the app's own renderer tracks.
  nativeTextTrackCount(list: TextTrackList | undefined): number {
    let count = 0;
    for (let i = 0; list && i < list.length; i++) if (!this.ownsTextTrack(list[i])) count++;
    return count;
  }

  closeSubtitleSearch(): void {}

  // Whether an offset-capable subtitle is currently active (a subtitle is on and it's a
  // path whose cues we can shift — not the native-compositor CC).
  private subtitleOffsetAvailable(): boolean {
    if (this.pipeline.isMseActive()) return this.pipeline.mseSubtitleOptions().some(o => o.active);
    if (this.ccEnabled) return false;
    return this.selfRenderIndex >= 0;
  }

  /** State for the menu's "Subtitle Sync" row. */
  subtitleOffsetState(): { available: boolean; label: string } {
    return {
      available: this.subtitleOffsetAvailable(),
      label: formatSubtitleOffset(this.subtitleOffsetS),
    };
  }

  /** Set the subtitle offset (clamped), persist it per stream, and apply it live. */
  setSubtitleOffset(seconds: number): void {
    this.subtitleOffsetS = clampSubtitleOffset(seconds);
    const key = this.preferenceKey();
    if (key) StorageService.setSubtitleOffset(key, this.subtitleOffsetS);
    this.applySubtitleOffset();
    log.debug('subtitle offset', formatSubtitleOffset(this.subtitleOffsetS),
      key ? '(persisted)' : '(not persisted)');
  }

  // Push the current offset to every engine. Owned tracks are shifted by their engine;
  // foreign native tracks (hls.js preview) go through the idempotent shifter.
  private applySubtitleOffset(): void {
    const seconds = this.subtitleOffsetS;
    this.subs.setOffset(seconds);
    this.dashSubs.setOffset(seconds);
    const list = this.options.getVideoElement()?.textTracks;
    if (list) for (let i = 0; i < list.length; i++) {
      const track = list[i];
      if (track.kind !== 'subtitles' && track.kind !== 'captions') continue;
      if (this.ownsTextTrack(track)) continue; // an engine already shifted these
      shiftForeignTrack(track, seconds);
    }
  }

  // Load the saved offset for the current stream and apply it (called on tune-in).
  private loadSubtitleOffset(): void {
    this.subtitleOffsetS = StorageService.getSubtitleOffset(this.preferenceKey());
    this.applySubtitleOffset();
  }

  subtitleSearchAvailable(): boolean {
    return false;
  }

  subtitleTranslationLabel(): string | null {
    return null;
  }

  subtitleTranslationLanguages(): TranslationLanguageOption[] | null {
    return null;
  }

  translateSubtitles(_target?: string): void {}

  async openSubtitleSearch(): Promise<void> {}

  /**
   * Normalized audio renditions of the active stream — from hls.js in the desktop
   * preview, or the native `HTMLMediaElement.audioTracks` on webOS (whose alternate
   * tracks come back empty-named, so real labels are overlaid from the parsed
   * manifest — see the manifest handling in PlayerPipeline).
   */
  private audioOptions(): AudioOption[] {
    if (this.pipeline.isMseActive()) return this.pipeline.mseAudioOptions();
    if (this.pipeline.isLunaActive()) return this.lunaAudioOptions().options;
    const list = this.options.getVideoElement()?.audioTracks;
    if (!list) return [];
    return mergeManifestNames(nativeAudioOptions(list), this.manifestAudio);
  }

  // Picker-facing options. When webOS collapses same-language renditions (the
  // native list is shorter than the manifest), surface every manifest rendition
  // but mark the hidden ones unavailable — the TV can't switch to them, so the
  // picker grays them rather than pretending. `available` assumes the manifest
  // lists the native-exposed renditions first (default / first-per-language).
  private displayAudioOptions(): Array<AudioOption & { available: boolean }> {
    const options = this.audioOptions();
    if (this.manifestAudio.length > options.length && !this.pipeline.isLunaActive()) {
      return this.manifestAudio.map((manifest, index) => ({
        index,
        name: manifest.name,
        lang: manifest.lang,
        isDefault: manifest.isDefault,
        // Mark the playing native track, not the manifest DEFAULT flag — a
        // non-conformant playlist can carry >1 DEFAULT=YES (collapsed alternates),
        // which would otherwise check several rows at once.
        active: index < options.length ? options[index].active : false,
        available: index < options.length,
      }));
    }
    return options.map(option => ({ ...option, available: true }));
  }

  /** Audio tracks for the picker. Labels prefer name, then language, then a position. */
  getAudioTracks(): AudioTrackOption[] {
    const options = this.displayAudioOptions();
    return options.map(option => ({
      index: option.index,
      label: this.audioOptionLabel(option, options),
      active: option.active,
      available: option.available,
    }));
  }

  /** Switch the active audio track and remember it for this channel. No-op for a
   *  grayed (unavailable) track — webOS can't switch to a collapsed rendition. */
  selectAudioTrack(index: number): void {
    const option = this.displayAudioOptions().find(item => item.index === index);
    if (!option || !option.available) return;
    if (this.pipeline.isLunaActive()) {
      this.switchLunaAudio(option);
      return;
    }
    if (this.pipeline.isMseActive()) {
      if (!this.pipeline.setMseAudioTrack(index)) return;
    } else {
      const list = this.options.getVideoElement()?.audioTracks;
      if (!list || index < 0 || index >= list.length) return;
      for (let i = 0; i < list.length; i++) list[i].enabled = (i === index);
    }
    this.rememberAudio(option);
    showToast(t('player.switchingAudio', { name: audioLabel(option) }));
  }

  // Luna names only what the manifest pairs one-to-one; otherwise a language
  // (as an endonym) or, when two unnamed tracks share it, a position.
  private audioOptionLabel(option: AudioOption, options: readonly AudioOption[]): string {
    if (!this.pipeline.isLunaActive() || option.name || !option.lang) return audioLabel(option);
    const key = languageKey(option.lang);
    const shared = options.some(other => other.index !== option.index && !other.name
      && (key ? languageKey(other.lang) === key : other.lang === option.lang));
    return shared ? audioLabel({ ...option, lang: '' }) : languageName(option.lang);
  }

  lunaAtmos(): boolean {
    if (!this.manifestAudio.some(track => track.atmos)) return false;
    const tracks = this.pipeline.lunaAudioTracks();
    const { renditions } = mapLunaAudio(tracks, this.manifestAudio);
    if (!renditions) return false;
    const selected = tracks.filter(track => track.selected);
    if (selected.length !== 1 || !renditions[selected[0].index]?.atmos) return false;
    // Order alone can label a picker row, but cannot distinguish JOC from
    // ordinary audio among renditions with the same (or missing) language.
    const key = audioLanguageKey(selected[0].language);
    return renditions.every(track => track.atmos || (!!key && audioLanguageKey(track.lang) !== key));
  }

  private lunaAudioOptions(): { options: AudioOption[]; naming: string } {
    const tracks = this.pipeline.lunaAudioTracks();
    const { renditions, naming } = mapLunaAudio(tracks, this.manifestAudio);
    const options = tracks.map(track => {
      const rendition = renditions?.[track.index];
      return {
        index: track.index,
        name: rendition?.name ?? '',
        lang: rendition?.lang || track.language,
        // UMS's pick stands in for the manifest DEFAULT, as on the native path.
        isDefault: track.selected,
        active: track.selected,
      };
    });
    return { options, naming };
  }

  // The saved pick is matched once UMS lists the audio and the manifest has
  // settled (its names may be what the pick saved), once per load.
  applyLunaAudioSelection(): void {
    if (!this.pipeline.isLunaActive() || this.lunaAudioReported || !this.manifestSettled) return;
    const { options, naming } = this.lunaAudioOptions();
    if (options.length < 2) return;
    this.lunaAudioReported = true;
    const pref = StorageService.getAudioPref(this.preferenceKey());
    // UMS may list ISO 639-2 codes where the pick saved a 2-letter one.
    const keyed = options.map(option => ({ ...option, lang: audioLanguageKey(option.lang) }));
    // Names paired by position are display-only: a wrong guess must not switch.
    const paired = naming !== 'order';
    const keyedPref = pref && paired ? { name: pref.name, lang: audioLanguageKey(pref.lang) } : null;
    const index = chooseAudioIndex(keyed, keyedPref);
    const matched = isPrefMatch(keyed.find(option => option.index === index), keyedPref);
    const pick = !pref ? 'none' : !paired ? 'unpaired' : matched ? 'saved' : 'missed';
    this.logAudioChoice('luna', options, pref, index);
    log.info('Luna audio tracks', 'event=audio.luna.tracks', this.options.playbackLabel(),
      `count=${String(options.length)}`, `manifest=${String(this.manifestAudio.length)}`,
      `naming=${naming}`, `pick=${pick}`, `index=${String(index)}`);
    const option = options.find(item => item.index === index);
    if (!matched || !option || option.active || this.lunaAudioPicked) return;
    this.switchLunaAudio(option, false);
  }

  // The menu reads UMS's selection, so a refused switch leaves the old track checked.
  private switchLunaAudio(option: AudioOption, user = true): void {
    const seq = ++this.lunaAudioSeq;
    if (user) {
      this.lunaAudioPicked = true;
      showToast(t('player.switchingAudio', {
        name: this.audioOptionLabel(option, this.lunaAudioOptions().options),
      }));
    }
    void this.pipeline.selectLunaAudio(option.index).then(ok => {
      if (ok && user && seq === this.lunaAudioSeq) this.rememberAudio(option);
    });
  }

  private rememberAudio(option: AudioOption): void {
    const key = this.preferenceKey();
    if (key) StorageService.setAudioPref(key, { name: option.name, lang: option.lang });
    log.info('audio: user picked', option.index, audioLabel(option),
      key ? '— saved to storage' : '(no channel key, not saved)');
  }

  // Report the storage read and the resolved track on every tune-in — even when
  // no switch is needed (the chosen track is already active) — so the default
  // pick and the pref lookup are both visible in the log.
  private logAudioChoice(
    path: string,
    options: AudioOption[],
    pref: AudioPref | null,
    index: number,
  ): void {
    const option = options.find(item => item.index === index);
    const label = option
      ? audioLabel(option)
      : t('player.audioFallback', { number: index + 1 });
    log.info(`audio: ${path} | tracks:`, options.length,
      '| storage pref:', pref ? (pref.name || pref.lang || '(unnamed)') : 'none',
      '| using:', index, label,
      isPrefMatch(option, pref) ? '(saved pref)' : '(stream default)');
  }

  // Re-apply the remembered choice on tune-in; with no saved pick the stream
  // default stands. hls.js drives its own rendition, so the two paths are split.
  applyHlsAudioSelection(): void {
    if (!this.pipeline.isMseActive()) return;
    const options = this.audioOptions();
    if (options.length < 2) return;
    const pref = StorageService.getAudioPref(this.preferenceKey());
    const index = chooseAudioIndex(options, pref);
    this.logAudioChoice('hls', options, pref, index);
    if (index >= 0) this.pipeline.setMseAudioTrack(index);
  }

  applyNativeAudioSelection(): void {
    if (this.pipeline.isMseActive()) return; // hls.js owns the rendition; videoEl exposes only the active one
    if (this.pipeline.isLunaActive()) return; // the element holds only the placeholder clip
    this.restoreNativeAudio();
  }

  private restoreNativeAudio(): void {
    const list = this.options.getVideoElement()?.audioTracks;
    if (!list || list.length < 2) return;
    const options = this.audioOptions();
    const pref = StorageService.getAudioPref(this.preferenceKey());
    const index = chooseAudioIndex(options, pref);
    this.logAudioChoice('native', options, pref, index);
    if (index < 0 || list[index].enabled) return; // already active — don't disturb playback
    for (let i = 0; i < list.length; i++) list[i].enabled = (i === index);
  }

  /**
   * Normalized subtitle renditions of the active stream — from hls.js in the
   * desktop preview, or the native `HTMLMediaElement.textTracks` on webOS (whose
   * tracks can come back empty-named, so real labels are overlaid from the parsed
   * manifest — see the manifest handling in PlayerPipeline).
   */
  private subtitleOptions(): SubtitleOption[] {
    if (this.pipeline.isMseActive()) return this.pipeline.mseSubtitleOptions();
    // webOS native live/catch-up: in-manifest WebVTT is self-rendered (not surfaced
    // as switchable textTracks), so the choices are the parsed master renditions and
    // the active one is what we self-render.
    const options = manifestSubtitleOptions(this.manifestSubtitles, this.selfRenderIndex);
    const native = options.filter(option =>
      this.manifestSubtitles[option.index]?.dash?.kind === 'native');
    // The firmware compositor draws only the first native AdaptationSet,
    // whatever its role, so that is the one the menu can truthfully name.
    return options.filter(option =>
      this.manifestSubtitles[option.index]?.dash?.kind !== 'native'
      || option.index === native[0]?.index);
  }

  // Each displayed rendition has a distinct control path. Native DASH exposes
  // one compositor toggle because setSubtitleEnable cannot select a rendition.
  private displaySubtitleOptions(): Array<SubtitleOption & { available: boolean }> {
    return this.subtitleOptions().map(option => ({
      ...option,
      available: !this.unavailableSubs.has(option.index),
    }));
  }

  /** Subtitle tracks for the picker (the menu prepends its own "Off" row). On the
   *  webOS native path a single "Closed Captions" toggle is appended when the
   *  manifest declares in-band CEA-608/708 — drawn by the native compositor. */
  getSubtitleTracks(): SubtitleTrackOption[] {
    const tracks: SubtitleTrackOption[] = this.displaySubtitleOptions().map(option => ({
      index: option.index,
      menuIndex: option.menuIndex,
      label: subtitleLabel(option),
      active: option.active,
      available: option.available,
    }));
    if (this.ccAvailable()) {
      tracks.push({
        index: CC_SUBTITLE_INDEX,
        label: closedCaptionLabel(this.manifestClosedCaptions),
        // A pick re-renders the menu before setSubtitleEnable answers.
        active: (this.ccPending ?? this.ccEnabled) && this.selfRenderIndex < 0,
        available: true,
      });
    }
    return tracks;
  }

  // In-band CC is offered only on webOS (setSubtitleEnable is a Luna verb),
  // native or Luna playback, and only when the master advertises CLOSED-CAPTIONS.
  private ccAvailable(): boolean {
    return isWebOS() && this.manifestClosedCaptions.length > 0;
  }

  /** Switch the active subtitle (index -1 = off, -2 = in-band CC) and remember it
   *  for this channel. No-op for a grayed (unavailable) track the platform didn't
   *  expose. CC and the other subtitle paths are mutually exclusive. */
  selectSubtitleTrack(index: number, announce = true): void {
    if (index === CC_SUBTITLE_INDEX) {
      this.ccRefusedMediaId = '';
      this.subs.stop(); // self-render and the native compositor can't both draw
      this.dashSubs.stop();
      this.selfRenderIndex = -1;
      this.setNativeCC(true);
      this.rememberSubtitle({ off: false, cc: true, name: '', lang: '' });
      showToast(t('player.subtitlesTrack', {
        name: closedCaptionLabel(this.manifestClosedCaptions),
      }));
      return;
    }
    if (index === -1) {
      this.ccRefusedMediaId = '';
      this.setNativeCC(false);
      this.applySubtitleChoice(-1);
      this.rememberSubtitle({ off: true, name: '', lang: '' });
      showToast(t('player.subtitlesOff'));
      return;
    }
    const option = this.displaySubtitleOptions().find(item => item.index === index);
    if (!option || !option.available) return;
    this.ccRefusedMediaId = '';
    this.setNativeCC(false);
    this.subtitlePick = 'user';
    this.applySubtitleChoice(index);
    const forced = option.isForced ? { forced: true } : {};
    this.rememberSubtitle({ off: false, name: option.name, lang: option.lang, ...forced });
    if (announce) showToast(t('player.subtitlesTrack', { name: subtitleLabel(option) }));
  }

  // Toggle the native caption compositor (CEA-608/708, IMSC/stpp and wvtt) via Luna. Only
  // fires on a real state change of the current pipeline, and needs its mediaId — the
  // native element's once decoding starts, or on Luna playback the Luna pipeline's own
  // (the element's is the placeholder's). selectTrack is deliberately avoided:
  // it decode-freezes the video, so this is enable/disable only.
  private setNativeCC(enable: boolean): void {
    if (!isWebOS()) return;
    const luna = this.pipeline.isLunaActive();
    const mediaId = luna
      ? this.pipeline.lunaMediaId()
      : (this.options.getVideoElement() as (HTMLVideoElement & { mediaId?: string }) | null)?.mediaId;
    if (!mediaId) {
      if (enable) log.warn('CC: no mediaId yet — will retry on track/metadata events');
      return;
    }
    if (mediaId !== this.ccMediaId) {
      // A new pipeline starts with captions off; answers for the old one are stale.
      this.ccMediaId = mediaId;
      this.ccEnabled = false;
      this.ccPending = null;
      this.ccRequestSeq++;
    }
    if (this.ccPending === enable || (this.ccPending === null && enable === this.ccEnabled)) return;
    if (enable && mediaId === this.ccRefusedMediaId) return;
    if (!isLunaAvailable()) return;
    const requestSeq = ++this.ccRequestSeq;
    this.ccPending = enable;
    lunaRequest('luna://com.webos.media', {
      method: 'setSubtitleEnable',
      parameters: { mediaId, enable },
      onSuccess: () => {
        if (requestSeq !== this.ccRequestSeq) return;
        this.ccEnabled = enable;
        this.ccPending = null;
        log.info('CC: setSubtitleEnable', enable, 'ok');
      },
      onFailure: (error) => {
        if (requestSeq !== this.ccRequestSeq) return;
        this.ccPending = null;
        log.warn('CC: setSubtitleEnable failed:', JSON.stringify(error));
        if (luna) {
          log.warn('Luna subtitle compositor refused', 'event=subtitles.luna.compositor.failed',
            this.options.playbackLabel(), `enable=${String(enable)}`,
            `code=${String(typeof error.errorCode === 'number' ? error.errorCode : -1)}`);
          if (enable) {
            // Every buffering cycle replays `playing`; don't re-ask this pipeline.
            this.ccRefusedMediaId = mediaId;
            if (this.manifestSubtitles[this.selfRenderIndex]?.dash?.kind === 'native') {
              this.unavailableSubs.add(this.selfRenderIndex);
              this.selfRenderIndex = -1;
            }
          }
        }
        this.options.onChanged?.();
      },
    });
  }

  // Route a subtitle pick to the active engine (index -1 = off). stpp and wvtt
  // use the native compositor; the webOS native path self-renders the chosen WebVTT
  // rendition. selectTrack is never used — it decode-freezes the video on webOS.
  private applySubtitleChoice(index: number): void {
    this.applySubtitleChoiceRaw(index);
    this.applySubtitleOffset();
  }

  private applySubtitleChoiceRaw(index: number): void {
    if (this.pipeline.isMseActive()) {
      this.pipeline.setMseSubtitleTrack(index);
      return;
    }
    const manifest = index >= 0 ? this.manifestSubtitles[index] : undefined;
    const video = this.options.getVideoElement();
    if (!manifest || !video || !this.masterUrl) {
      this.subs.stop();
      this.dashSubs.stop();
      this.setNativeCC(false);
      this.selfRenderIndex = -1;
      return;
    }
    this.selfRenderIndex = index;
    const want = {
      name: manifest.name,
      lang: manifest.lang,
    };
    if (manifest.dash?.kind === 'native') {
      this.subs.stop();
      this.dashSubs.stop();
      this.setNativeCC(true);
    } else if (manifest.dash?.kind === 'webvtt') {
      this.subs.stop();
      this.setNativeCC(false);
      const clock = this.pipeline.lunaClock();
      if (clock) {
        log.info('Luna subtitles self-rendered', 'event=subtitles.luna.start',
          this.options.playbackLabel(), `index=${String(index)}`,
          `count=${String(this.manifestSubtitles.length)}`, `pick=${this.subtitlePick}`, 'format=dash');
      }
      // Every reason DASH reports is permanent.
      const onUnavailable = clock || this.masterText !== undefined
        ? (reason: string) => this.lunaSubsUnavailable(index, reason, true)
        : undefined;
      void this.dashSubs.start(video, this.masterUrl, want, clock ?? undefined, this.masterText, onUnavailable);
    } else {
      this.dashSubs.stop();
      this.setNativeCC(false);
      const luna = this.lunaSubtitleOptions(index);
      if (luna) {
        log.info('Luna subtitles self-rendered', 'event=subtitles.luna.start',
          this.options.playbackLabel(), `index=${String(index)}`,
          `count=${String(this.manifestSubtitles.length)}`, `pick=${this.subtitlePick}`, 'format=hls');
        luna.masterText = this.masterText;
        void this.subs.start(video, this.masterUrl, want, luna);
      } else {
        void this.subs.start(video, this.masterUrl, want, { masterText: this.masterText });
      }
    }
  }

  // Luna plays behind a placeholder element, so cues follow Luna's clock, and
  // a failed header-less subtitle fetch stays silent. A rendition that can
  // never render moves the checkmark to Off without touching the saved pick.
  private lunaSubtitleOptions(index: number): HlsSubtitlesOptions | null {
    const clock = this.pipeline.lunaClock();
    if (!clock) return null;
    return {
      clock,
      onAnchor: (src, holdBackS) => {
        log.info('Luna subtitles anchored', 'event=subtitles.luna.anchor',
          this.options.playbackLabel(), `src=${src}`, `holdBackS=${String(holdBackS)}`);
      },
      onClockWait: waitedMs => {
        log.warn('Luna subtitles wait for the playback clock', 'event=subtitles.luna.clock.waiting',
          this.options.playbackLabel(), `waitedMs=${String(waitedMs)}`);
      },
      onUnavailable: reason => this.lunaSubsUnavailable(index, reason, isPermanentSubtitleFailure(reason)),
    };
  }

  private lunaSubsUnavailable(index: number, reason: string, permanent: boolean): void {
    const label = this.options.playbackLabel();
    // A service-read MPD also reaches the element after a Luna fallback;
    // only Luna playback logs its failures.
    const luna = this.pipeline.lunaClock() !== null;
    if (luna && (this.lunaSubsReported === 'none' || (permanent && this.lunaSubsReported === 'transient'))) {
      this.lunaSubsReported = permanent ? 'permanent' : 'transient';
      log.info('Subtitles unavailable on Luna playback', 'event=subtitles.luna.unavailable',
        label, 'stage=render', `reason=${reason}`);
    }
    if (!permanent || this.selfRenderIndex !== index) return;
    this.unavailableSubs.add(index);
    this.selfRenderIndex = -1;
    this.subs.stop();
    this.dashSubs.stop();
    if (luna) {
      log.info('Luna subtitle selection reset to Off', 'event=subtitles.luna.reset',
        label, `index=${String(index)}`, `reason=${reason}`);
    }
    this.options.onChanged?.();
  }

  /** Playback changed path mid-load; the next manifest restarts the remembered pick. */
  stopSelfRender(): void {
    this.unavailableSubs.clear();
    // The old pipeline's caption answers are stale; the new path starts off.
    this.ccRequestSeq++;
    this.ccPending = null;
    this.ccEnabled = false;
    this.ccMediaId = '';
    if (this.selfRenderIndex < 0 && !this.subs.active && !this.dashSubs.active) return;
    this.subs.stop();
    this.dashSubs.stop();
    this.selfRenderIndex = -1;
    log.info('Self-rendered subtitles stopped', 'event=subtitles.self_render.stopped',
      this.options.playbackLabel(), 'reason=path_change');
  }

  // Spec-correct tune-in default for self-rendered WebVTT: subtitles stay off
  // unless a rendition is FORCED, or the user saved a pick for this channel.
  // DEFAULT=YES does not auto-enable — per HLS it only marks the preferred
  // rendition once subtitles are on. A saved CC pick is applied separately.
  private applySelfRenderSelection(): void {
    if (this.pipeline.isMseActive()) return;
    const pref = StorageService.getSubtitlePref(this.preferenceKey());
    this.loadSubtitleOffset();
    if (pref?.cc) {
      this.applySubtitleChoice(-1);
      return;
    } // CC path owns it
    const options = this.subtitleOptions();
    const index = chooseSubtitleIndex(options, pref);
    this.logSubtitleChoice('self-render', options, pref, index);
    this.subtitlePick = pref && !pref.off ? 'saved' : 'forced';
    this.applySubtitleChoice(index);
  }

  private rememberSubtitle(pref: SubtitlePref): void {
    const key = this.preferenceKey();
    if (key) StorageService.setSubtitlePref(key, pref);
    log.info('subtitle: user picked',
      pref.off ? 'Off' : (pref.name || pref.lang || '(unnamed)'),
      key ? '— saved to storage' : '(no channel key, not saved)');
  }

  private logSubtitleChoice(
    path: string,
    options: SubtitleOption[],
    pref: SubtitlePref | null,
    index: number,
  ): void {
    const option = options.find(item => item.index === index);
    const label = index < 0
      ? t('common.off')
      : option
        ? subtitleLabel(option)
        : t('player.subtitleFallback', { number: index + 1 });
    const source = pref?.off
      ? '(off pref)'
      : isSubtitlePrefMatch(option, pref)
        ? '(saved pref)'
        : '(stream default)';
    log.info(`subtitle: ${path} | tracks:`, options.length,
      '| storage pref:',
      pref ? (pref.off ? 'off' : (pref.name || pref.lang || '(unnamed)')) : 'none',
      '| using:', index, label, source);
  }

  // Re-apply the remembered choice on tune-in. With no saved pick subtitles stay
  // off unless the stream marks one forced. hls.js drives its own rendition, so
  // the two paths are split like audio.
  applyHlsSubtitleSelection(): void {
    if (!this.pipeline.isMseActive()) return;
    const options = this.subtitleOptions();
    if (!options.length) return;
    const pref = StorageService.getSubtitlePref(this.preferenceKey());
    const index = chooseSubtitleIndex(options, pref);
    this.logSubtitleChoice('hls', options, pref, index);
    this.pipeline.setMseSubtitleTrack(index);
    this.loadSubtitleOffset();
  }

  // Re-apply a remembered subtitle choice on the native path once the pipeline/
  // manifest confirms tracks exist (fires on loadedmetadata, an addtrack event,
  // and after the manifest parse). VOD picks from the in-container textTracks;
  // live/catch-up WebVTT is handled by applySelfRenderSelection, CC below.
  applyNativeSubtitleSelection(): void {
    if (this.pipeline.isMseActive()) return; // hls.js owns the rendition and its native text tracks
    const pref = StorageService.getSubtitlePref(this.preferenceKey());
    if (this.ccAvailable() && pref?.cc) {
      this.subs.stop(); // self-render and the native compositor can't both draw
      this.dashSubs.stop();
      this.selfRenderIndex = -1;
      this.setNativeCC(true);
      return;
    }
    const selected = this.manifestSubtitles[this.selfRenderIndex];
    if (selected?.dash?.kind === 'native') this.setNativeCC(true);
  }

  reapplyNativeSubtitleCompositor(): void {
    if (this.pipeline.isMseActive() || this.options.getVod()) return;
    const pref = StorageService.getSubtitlePref(this.preferenceKey());
    const selected = this.manifestSubtitles[this.selfRenderIndex];
    if ((this.ccAvailable() && pref?.cc) || selected?.dash?.kind === 'native') {
      this.setNativeCC(true);
    }
  }

  private preferenceKey(): string {
    return playbackPreferenceKey(this.options.getChannel(), this.options.getVod());
  }
}
