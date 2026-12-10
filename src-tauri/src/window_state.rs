//! Size and place of the main window across restarts (ADR-0017). A few lines instead of a
//! plugin, in line with replicating before depending. Physical pixels, as Windows reports
//! them. What was saved on a screen that is gone must not leave the window out of reach.

use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedWindow {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
}

/// The usable rectangle of a monitor.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    pub width: u32,
    pub height: u32,
    /// None: this spot is on no screen today, so the window keeps its default place.
    pub position: Option<(i32, i32)>,
    pub maximized: bool,
}

/// How much of the title bar must be on a screen for the window to count as reachable.
const GRAB_WIDTH: i64 = 120;
const GRAB_HEIGHT: i64 = 30;

fn title_bar_reachable(saved: &SavedWindow, area: &Area) -> bool {
    let left = i64::from(saved.x).max(i64::from(area.x));
    let right = (i64::from(saved.x) + i64::from(saved.width))
        .min(i64::from(area.x) + i64::from(area.width));
    let top = i64::from(saved.y).max(i64::from(area.y));
    let bottom = (i64::from(saved.y) + GRAB_HEIGHT).min(i64::from(area.y) + i64::from(area.height));
    right - left >= GRAB_WIDTH && bottom - top >= GRAB_HEIGHT
}

/// Where the saved window goes given today's screens. None when nothing usable was saved.
pub fn placement(saved: &SavedWindow, monitors: &[Area], min: (u32, u32)) -> Option<Placement> {
    if saved.width == 0 || saved.height == 0 || monitors.is_empty() {
        return None;
    }
    let max_width = monitors
        .iter()
        .map(|m| m.width)
        .max()
        .unwrap_or(saved.width);
    let max_height = monitors
        .iter()
        .map(|m| m.height)
        .max()
        .unwrap_or(saved.height);
    let reachable = monitors.iter().any(|m| title_bar_reachable(saved, m));
    Some(Placement {
        width: saved.width.min(max_width).max(min.0),
        height: saved.height.min(max_height).max(min.1),
        position: reachable.then_some((saved.x, saved.y)),
        maximized: saved.maximized,
    })
}

/// What a window event leaves to save: a maximized or minimized window reports a size or
/// a place that is not the one to come back to, so those keep the last normal ones.
pub fn remember(
    previous: Option<SavedWindow>,
    now: SavedWindow,
    minimized: bool,
) -> Option<SavedWindow> {
    if minimized {
        return previous;
    }
    if now.maximized {
        return Some(match previous {
            Some(normal) => SavedWindow {
                maximized: true,
                ..normal
            },
            None => now,
        });
    }
    Some(now)
}

pub fn load(path: &Path) -> Option<SavedWindow> {
    serde_json::from_str(&std::fs::read_to_string(path).ok()?).ok()
}

pub fn save(path: &Path, saved: &SavedWindow) -> std::io::Result<()> {
    let text = serde_json::to_vec(saved).map_err(std::io::Error::other)?;
    crate::album::atomic_write(path, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MIN: (u32, u32) = (960, 640);
    const SCREEN: Area = Area {
        x: 0,
        y: 0,
        width: 1920,
        height: 1040,
    };

    fn saved(x: i32, y: i32, width: u32, height: u32) -> SavedWindow {
        SavedWindow {
            x,
            y,
            width,
            height,
            maximized: false,
        }
    }

    #[test]
    fn a_window_on_screen_comes_back_as_it_was() {
        let p = placement(&saved(100, 50, 1400, 900), &[SCREEN], MIN).unwrap();
        assert_eq!(
            p,
            Placement {
                width: 1400,
                height: 900,
                position: Some((100, 50)),
                maximized: false
            }
        );
    }

    #[test]
    fn a_window_on_a_screen_that_is_gone_keeps_its_size_but_not_its_place() {
        let p = placement(&saved(2500, 100, 1400, 900), &[SCREEN], MIN).unwrap();
        assert_eq!(p.position, None);
        assert_eq!((p.width, p.height), (1400, 900));
    }

    #[test]
    fn a_second_screen_counts_even_at_negative_coordinates() {
        let left = Area {
            x: -1920,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let p = placement(&saved(-1500, 100, 1000, 700), &[SCREEN, left], MIN).unwrap();
        assert_eq!(p.position, Some((-1500, 100)));
    }

    #[test]
    fn the_title_bar_must_be_within_reach() {
        assert_eq!(
            placement(&saved(1800, 100, 1000, 700), &[SCREEN], MIN)
                .unwrap()
                .position,
            Some((1800, 100)),
            "120 px are enough to grab it"
        );
        assert_eq!(
            placement(&saved(1801, 100, 1000, 700), &[SCREEN], MIN)
                .unwrap()
                .position,
            None,
            "119 px are not"
        );
        assert_eq!(
            placement(&saved(100, 1010, 1000, 700), &[SCREEN], MIN)
                .unwrap()
                .position,
            Some((100, 1010))
        );
        assert_eq!(
            placement(&saved(100, 1011, 1000, 700), &[SCREEN], MIN)
                .unwrap()
                .position,
            None,
            "the bar is below the screen"
        );
        assert_eq!(
            placement(&saved(100, -5, 1000, 700), &[SCREEN], MIN)
                .unwrap()
                .position,
            None,
            "the bar is above the screen"
        );
    }

    #[test]
    fn the_size_stays_between_the_minimum_and_the_largest_screen() {
        let small = placement(&saved(0, 0, 300, 200), &[SCREEN], MIN).unwrap();
        assert_eq!((small.width, small.height), MIN);
        let big = placement(&saved(0, 0, 5000, 3000), &[SCREEN], MIN).unwrap();
        assert_eq!((big.width, big.height), (1920, 1040));
    }

    #[test]
    fn nothing_usable_gives_no_placement() {
        assert_eq!(placement(&saved(0, 0, 0, 900), &[SCREEN], MIN), None);
        assert_eq!(placement(&saved(0, 0, 1000, 0), &[SCREEN], MIN), None);
        assert_eq!(placement(&saved(0, 0, 1000, 900), &[], MIN), None);
    }

    #[test]
    fn minimizing_and_maximizing_keep_the_normal_size() {
        let normal = saved(100, 50, 1400, 900);
        let minimized = saved(-32000, -32000, 160, 28);
        assert_eq!(remember(Some(normal), minimized, true), Some(normal));
        assert_eq!(remember(None, minimized, true), None);

        let full = SavedWindow {
            x: -8,
            y: -8,
            width: 1936,
            height: 1056,
            maximized: true,
        };
        assert_eq!(
            remember(Some(normal), full, false),
            Some(SavedWindow {
                maximized: true,
                ..normal
            })
        );
        assert_eq!(
            remember(None, full, false),
            Some(full),
            "there is nothing better to keep"
        );
        assert_eq!(remember(Some(full), normal, false), Some(normal));
    }

    #[test]
    fn it_round_trips_on_disk_and_a_bad_file_reads_as_nothing() {
        let dir = std::env::temp_dir().join(format!("rayao-window-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join("window-state.json");
        assert_eq!(load(&path), None);
        let value = SavedWindow {
            x: -10,
            y: 20,
            width: 1200,
            height: 800,
            maximized: true,
        };
        save(&path, &value).unwrap();
        assert_eq!(load(&path), Some(value));
        std::fs::write(&path, "{no").unwrap();
        assert_eq!(load(&path), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
