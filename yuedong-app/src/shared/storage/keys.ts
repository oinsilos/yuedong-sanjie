/**
 * 本地存储 key 常量（单一来源）。
 * 既有 key 名是线上数据兼容契约，禁止改名；新 key 一律在此登记。
 */
export const STORAGE_KEYS = {
  /* 既有（勿改） */
  manifestCache: 'ydsj_manifest_cache_v1',
  domainCache: 'ydsj_domain_cache_v1',
  playlists: 'ydsj_playlists_v1',
  playlistTracks: 'ydsj_playlist_tracks_v1',
  downloadSettings: 'ydsj_dl_settings_v1',
  history: 'ydsj_history_v1',
  historyMockCleared: 'ydsj_history_mock_cleared_v1',
  liveFavs: 'ydsj_live_favs_v1',
  bookSourceHealth: 'ydsj_book_source_health_v1',
  serverConfig: 'ydsj_server_config_v1',
  syncState: 'ydsj_sync_state_v1',

  /* v2 新增 */
  vodFavorites: 'ydsj_vod_favorites_v1',
  bookshelf: 'ydsj_bookshelf_v1',
  readerPrefs: 'ydsj_reader_prefs_v1',
  musicSearchHistory: 'ydsj_music_search_history_v1',
  bookSearchHistory: 'ydsj_book_search_history_v1',
  globalSearchHistory: 'ydsj_global_search_history_v1',
  skippedUpdateVersion: 'ydsj_skipped_update_version_v1',
} as const;