# Unsupported Features and Limitations

The following features are unsupported or intentionally out of scope. Most
are webOS platform limitations; the rest are design choices.

## Platform limitations

- **Recording:** webOS does not provide third-party apps with APIs to record
  IPTV streams or save recordings to USB storage. See
  [LG's response about USB access](https://forum.webostv.developer.lge.com/t/webos-internal-storage-and-usb/27902).
  Server-side recording through Tvheadend, Jellyfin, or a similar DVR backend
  is the recommended alternative.

- **Multiview:** webOS supports only one active media element at a time, so two
  channels cannot be played simultaneously. See
  [LG's documentation](https://webostv.developer.lge.com/faq/can-i-use-two-video-tags-at-the-same-time).

- **Playback speed for live TV and catch-up:** LG lists playback speeds
  other than `1.0` as unsupported, and the standard
  `HTMLMediaElement.playbackRate` has no effect on webOS. The native HLS and
  DASH pipelines accept `com.webos.media/setPlayRate` but keep playing at `1x`.
  Strimmi omits playback-speed controls and always plays at normal speed. See
  [LG's streaming specifications](https://webostv.developer.lge.com/develop/specifications/streaming-protocol-drm).

- **Adjustable audio offset (audio delay):** webOS gives web apps no way to
  delay audio against video for one app's playback. `HTMLMediaElement` has no
  offset property, and webOS TVs don't support Web Audio
  `createMediaElementSource`. The undocumented `mediaOption` field
  `option.lipsyncOffset` applies the same offset to both the audio and the
  video output, so the two stay aligned: a test shows a 500 ms value leaves a
  stream's beep and flash in sync. Kodi's native webOS port can offer an
  offset because it feeds the media pipeline itself and shifts the video
  timestamps. To correct a constant lip-sync error, use the TV's **Match
  Screen and Sound** sound setting; see
  [LG's guide](https://www.lg.com/us/support/help-library/how-to-sync-the-picture-and-sound-on-your-lg-tv--20155410401575).
  For drift that builds up during catch-up, use **Resync audio and video** in
  the player.

- **Match frame rate (auto frame rate, AFR):** webOS gives apps no control
  over the panel refresh rate, and the
  [`mediaOption` parameter](https://webostv.developer.lge.com/develop/guides/mediaoption-parameter)
  has no frame-rate field. None is needed: the TV reads the frame rate from the
  stream and drives the panel to match. On a 2025 OLED running webOS 10.3.1,
  `com.webos.service.videooutput/getStatus` reported the source frame rate
  exactly (23.976, 24, 25, 29.97, 50, and 59.94 fps) for both native `<video>`
  playback and MSE playback, the path Shaka uses. To remove 24p and 25p judder,
  turn on the TV's **Real Cinema** picture setting (called **Cinema Screen** on
  some models).

- **Transparent program guide over the playing video:** Strimmi keeps opaque
  panels for the Guide and OSD surfaces so text remains high-contrast and
  predictable across all 17 built-in themes and panel brightness levels; live
  video stays visible in the dedicated 480x270 PiP cutout.

## Design choices

- **Custom color-button mapping:** the remote's color buttons keep the same
  action in every section. Making them configurable would add many states and
  edge cases for a small gain, and remapping only some views would be
  confusing.

- **Persistent date and time:** a permanent clock is intentionally omitted to
  avoid distraction, screen obstruction, unnecessary updates, localization
  complexity, and OLED burn-in risk. The current time is available in the live
  player OSD.

- **Home page:** a separate home page with section shortcuts is intentionally
  omitted because it adds an extra step before reaching Live TV. The app opens
  directly into a useful section and can play the last watched channel on
  startup.
