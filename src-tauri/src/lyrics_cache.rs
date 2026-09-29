//! Small persistent key/value cache for lyrics fetched from the network, so a
//! track asked once never hits a provider again. Plain JSON on disk, bounded
//! to a few megabytes by evicting the oldest entries.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::Path;

/// Upper bound for the serialized cache; old entries are evicted past it.
pub const MAX_BYTES: usize = 5 * 1024 * 1024;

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
}

impl LyricsCache {
    pub fn load(path: &Path) -> LyricsCache {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let text = serde_json::to_string(self).map_err(std::io::Error::other)?;
        std::fs::write(path, text)
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.entries.get(key).map(|e| e.value.as_str())
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Inserts or replaces a value, then evicts the oldest entries until the
    /// cache fits in `max_bytes` (approximated by key + value lengths).
    pub fn set(&mut self, key: String, value: String, max_bytes: usize) {
        self.next_seq += 1;
        self.entries.insert(
            key,
            Entry {
                seq: self.next_seq,
                value,
            },
        );
        while self.approx_bytes() > max_bytes && self.entries.len() > 1 {
            let oldest = self
                .entries
                .iter()
                .min_by_key(|(_, e)| e.seq)
                .map(|(k, _)| k.clone());
            match oldest {
                Some(k) => {
                    self.entries.remove(&k);
                }
                None => break,
            }
        }
    }

    fn approx_bytes(&self) -> usize {
        self.entries
            .iter()
            .map(|(k, e)| k.len() + e.value.len() + 32)
            .sum()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn get_returns_what_set_stored_and_replaces_on_same_key() {
        let mut c = LyricsCache::default();
        c.set("a".into(), "uno".into(), MAX_BYTES);
        c.set("a".into(), "dos".into(), MAX_BYTES);
        assert_eq!(c.get("a"), Some("dos"));
        assert_eq!(c.get("b"), None);
        assert_eq!(c.len(), 1);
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
    fn a_single_oversized_entry_is_kept() {
        let mut c = LyricsCache::default();
        c.set("big".into(), "y".repeat(10_000), 100);
        assert_eq!(c.len(), 1);
    }

    #[test]
    fn round_trips_through_disk_and_tolerates_garbage() {
        let dir = std::env::temp_dir().join(format!("rayao-lyrics-{}", std::process::id()));
        let path = dir.join("cache.json");
        let mut c = LyricsCache::default();
        c.set("k".into(), "[00:01.00]hola".into(), MAX_BYTES);
        c.save(&path).unwrap();
        let back = LyricsCache::load(&path);
        assert_eq!(back.get("k"), Some("[00:01.00]hola"));
        std::fs::write(&path, "{not json").unwrap();
        assert_eq!(LyricsCache::load(&path).len(), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
