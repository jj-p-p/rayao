//! Small persistent key/value cache for lyrics fetched from the network, so a
//! track asked once never hits a provider again. Plain JSON on disk, bounded
//! to a few megabytes by evicting the oldest entries.
//!
//! Eviction is O(log n): entries are indexed by insertion sequence and the
//! byte total is kept incrementally, so a cache near its budget does not scan
//! every entry on each insert. Persistence is the caller's business (lib.rs
//! debounces the writes); `dirty` tells whether anything changed since the
//! last save.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

/// Upper bound for the serialized cache; old entries are evicted past it.
pub const MAX_BYTES: usize = 5 * 1024 * 1024;

/// Largest lyrics text one entry may hold (a synchronized lyric is a few KiB).
pub const MAX_VALUE_BYTES: usize = 256 * 1024;

/// Longest key accepted (keys are short track fingerprints).
pub const MAX_KEY_BYTES: usize = 1024;

/// Fixed per-entry overhead assumed on top of key + value lengths.
const ENTRY_OVERHEAD: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Entry {
    /// Monotonic insertion counter, used as the eviction order.
    seq: u64,
    value: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
pub struct LyricsCache {
    next_seq: u64,
    entries: BTreeMap<String, Entry>,
    /// seq -> key, oldest first. Rebuilt on load, kept in step by set().
    #[serde(skip)]
    order: BTreeMap<u64, String>,
    /// Approximate serialized size, maintained incrementally.
    #[serde(skip)]
    total_bytes: usize,
    #[serde(skip)]
    dirty: bool,
}

impl LyricsCache {
    pub fn load(path: &Path) -> LyricsCache {
        let mut cache: LyricsCache = std::fs::read_to_string(path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        cache.rebuild_index();
        cache
    }

    /// Recomputes the order index and the byte total from the entries (after
    /// deserializing, which skips both).
    fn rebuild_index(&mut self) {
        self.order = self
            .entries
            .iter()
            .map(|(k, e)| (e.seq, k.clone()))
            .collect();
        self.total_bytes = self
            .entries
            .iter()
            .map(|(k, e)| Self::cost(k, &e.value))
            .sum();
        self.dirty = false;
    }

    fn cost(key: &str, value: &str) -> usize {
        key.len() + value.len() + ENTRY_OVERHEAD
    }

    pub fn save(&mut self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let text = serde_json::to_string(self).map_err(std::io::Error::other)?;
        std::fs::write(path, text)?;
        self.dirty = false;
        Ok(())
    }

    /// True when set() ran since the last save() (or since load()).
    pub fn is_dirty(&self) -> bool {
        self.dirty
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.entries.get(key).map(|e| e.value.as_str())
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Approximate serialized size, as tracked incrementally.
    pub fn approx_bytes(&self) -> usize {
        self.total_bytes
    }

    /// `set` for values that come from the webview: an entry over the size caps is
    /// refused and the cache is left untouched.
    pub fn try_set(&mut self, key: String, value: String) -> Result<(), String> {
        if key.is_empty() || key.len() > MAX_KEY_BYTES {
            return Err("La clave de la letra no es válida.".to_string());
        }
        if value.len() > MAX_VALUE_BYTES {
            return Err(format!(
                "La letra es demasiado grande para guardarla (máximo {} KB).",
                MAX_VALUE_BYTES / 1024
            ));
        }
        self.set(key, value, MAX_BYTES);
        Ok(())
    }

    /// Inserts or replaces a value, then evicts the oldest entries until the
    /// cache fits in `max_bytes` (approximated by key + value lengths). A
    /// single entry over budget is kept: evicting it would leave nothing.
    pub fn set(&mut self, key: String, value: String, max_bytes: usize) {
        if let Some(old) = self.entries.remove(&key) {
            self.order.remove(&old.seq);
            self.total_bytes = self
                .total_bytes
                .saturating_sub(Self::cost(&key, &old.value));
        }
        self.next_seq += 1;
        self.total_bytes += Self::cost(&key, &value);
        self.order.insert(self.next_seq, key.clone());
        self.entries.insert(
            key,
            Entry {
                seq: self.next_seq,
                value,
            },
        );
        while self.total_bytes > max_bytes && self.entries.len() > 1 {
            let Some((&seq, _)) = self.order.iter().next() else {
                break;
            };
            let Some(oldest_key) = self.order.remove(&seq) else {
                break;
            };
            if let Some(gone) = self.entries.remove(&oldest_key) {
                self.total_bytes = self
                    .total_bytes
                    .saturating_sub(Self::cost(&oldest_key, &gone.value));
            }
        }
        self.dirty = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn recomputed_bytes(c: &LyricsCache) -> usize {
        c.entries
            .iter()
            .map(|(k, e)| k.len() + e.value.len() + ENTRY_OVERHEAD)
            .sum()
    }

    #[test]
    fn get_returns_what_set_stored_and_replaces_on_same_key() {
        let mut c = LyricsCache::default();
        c.set("a".into(), "uno".into(), MAX_BYTES);
        c.set("a".into(), "dos".into(), MAX_BYTES);
        assert_eq!(c.get("a"), Some("dos"));
        assert_eq!(c.get("b"), None);
        assert_eq!(c.len(), 1);
        assert_eq!(
            c.order.len(),
            1,
            "replacing a key must not leave a stale order slot"
        );
    }

    #[test]
    fn evicts_the_oldest_entries_first_when_over_budget() {
        let mut c = LyricsCache::default();
        // Each entry costs about 1 + 100 + 32 bytes; budget for roughly three.
        for i in 0..5 {
            c.set(i.to_string(), "x".repeat(100), 3 * 140);
        }
        assert!(c.len() <= 3, "len {}", c.len());
        assert_eq!(c.get("0"), None, "oldest must go first");
        assert_eq!(c.get("1"), None);
        assert!(c.get("4").is_some(), "newest must survive");
    }

    #[test]
    fn re_setting_a_key_makes_it_the_newest() {
        let mut c = LyricsCache::default();
        for i in 0..3 {
            c.set(i.to_string(), "x".repeat(100), MAX_BYTES);
        }
        c.set("0".into(), "y".repeat(100), MAX_BYTES);
        // Budget for two entries: "1" is now the oldest and must go, "0" stays.
        c.set("3".into(), "z".repeat(100), 2 * 140);
        assert_eq!(c.get("1"), None);
        assert!(c.get("0").is_some());
        assert!(c.get("3").is_some());
    }

    #[test]
    fn try_set_refuses_entries_over_the_caps_and_keeps_the_cache_intact() {
        let mut c = LyricsCache::default();
        c.try_set("ok".into(), "x".repeat(MAX_VALUE_BYTES)).unwrap();
        let before = c.approx_bytes();
        let err = c
            .try_set("big".into(), "x".repeat(MAX_VALUE_BYTES + 1))
            .unwrap_err();
        assert!(err.contains("demasiado grande"), "{err}");
        assert!(c.get("big").is_none());
        assert_eq!(c.approx_bytes(), before);
        // Replacing an existing key with an oversized value must not drop the old one.
        assert!(c
            .try_set("ok".into(), "y".repeat(MAX_VALUE_BYTES + 1))
            .is_err());
        assert_eq!(c.get("ok").map(str::len), Some(MAX_VALUE_BYTES));
        c.try_set("k".repeat(MAX_KEY_BYTES), "v".into()).unwrap();
        assert!(c
            .try_set("k".repeat(MAX_KEY_BYTES + 1), "v".into())
            .is_err());
        assert!(c.try_set(String::new(), "v".into()).is_err());
    }

    #[test]
    fn a_single_oversized_entry_is_kept() {
        let mut c = LyricsCache::default();
        c.set("big".into(), "y".repeat(10_000), 100);
        assert_eq!(c.len(), 1);
    }

    #[test]
    fn byte_total_is_tracked_incrementally_and_matches_a_full_recount() {
        let mut c = LyricsCache::default();
        for i in 0..50 {
            c.set(format!("k{i}"), "v".repeat(i * 7), 1_000);
        }
        c.set("k3".into(), "replaced".into(), 1_000);
        assert_eq!(c.approx_bytes(), recomputed_bytes(&c));
        assert!(c.approx_bytes() <= 1_000 || c.len() == 1);
    }

    #[test]
    fn dirty_flag_follows_set_and_save() {
        let dir = std::env::temp_dir().join(format!("rayao-lyrics-dirty-{}", std::process::id()));
        let path = dir.join("cache.json");
        let mut c = LyricsCache::default();
        assert!(!c.is_dirty());
        c.set("k".into(), "v".into(), MAX_BYTES);
        assert!(c.is_dirty());
        c.save(&path).unwrap();
        assert!(!c.is_dirty());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn round_trips_through_disk_and_tolerates_garbage() {
        let dir = std::env::temp_dir().join(format!("rayao-lyrics-{}", std::process::id()));
        let path = dir.join("cache.json");
        let mut c = LyricsCache::default();
        c.set("k".into(), "[00:01.00]hola".into(), MAX_BYTES);
        c.set("j".into(), "otra".into(), MAX_BYTES);
        c.save(&path).unwrap();
        let mut back = LyricsCache::load(&path);
        assert_eq!(back.get("k"), Some("[00:01.00]hola"));
        assert_eq!(
            back.approx_bytes(),
            recomputed_bytes(&back),
            "load must rebuild the byte total"
        );
        // The rebuilt order must still evict the oldest first.
        back.set("n".into(), "x".repeat(200), 1);
        assert_eq!(back.len(), 1);
        assert!(back.get("n").is_some());
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(LyricsCache::load(&path).len(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
