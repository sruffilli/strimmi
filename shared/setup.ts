// The setup state and actions as they travel between the TV, the bundled
// service, and the phone page. Types only.

// What GET /info tells the TV app about the service.
export interface ServiceInfo {
  ip: string;
  port: number;
  setupUrl: string;
  manualUrl: string;
  pairingCode: string;
  // Absolute runtime data path on the device, for debugging.
  dataDir?: string;
}

export interface ManualEpgSource {
  url: string;
  // Empty means the source applies to every playlist.
  playlistIds: string[];
}

export interface SetupState {
  playlists: Array<{ id: string; name: string; url: string; enabled?: boolean }>;
  manualEpgSources: ManualEpgSource[];
}

export type SetupActionPayload =
  | { type: 'playlist'; name: string; url: string }
  | { type: 'manual-epg-sources'; sources: ManualEpgSource[] }
  | { type: 'remove-source'; sourceId: string }
  | { type: 'set-source-enabled'; sourceId: string; enabled: boolean };

export type SetupAction = SetupActionPayload & { id: number };
