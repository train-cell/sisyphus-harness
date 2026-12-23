//! The sensors of Linux: files below `/proc` and `/sys`. The folder that they are read from is a value, so recorded files can
//! be read on any system.

use super::{Battery, Level, Reading, Sensors, cores};
use std::fs;
use std::path::{Path, PathBuf};

/// Reads the files of a system.
#[derive(Debug, Clone)]
pub struct Files {
    root: PathBuf,
}

/// Less than this part of the memory left, in percent.
const WARNING_PERCENT: u64 = 10;
const CRITICAL_PERCENT: u64 = 5;

impl Files {
    #[must_use]
    pub fn of_this_machine() -> Self {
        Self::below(Path::new("/"))
    }

    #[must_use]
    pub fn below(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
        }
    }

    fn text(&self, name: &str) -> Option<String> {
        fs::read_to_string(self.root.join(name)).ok()
    }

    /// Total bytes and the bytes that a new program could get.
    fn memory(&self) -> Option<(u64, u64)> {
        let text = self.text("proc/meminfo")?;
        let bytes = |name: &str| {
            let line = text.lines().find_map(|line| line.strip_prefix(name))?;
            let number: u64 = line.split_whitespace().next()?.parse().ok()?;
            number.checked_mul(1024)
        };
        let (total, free) = (bytes("MemTotal:")?, bytes("MemAvailable:")?);
        (total > 0 && free <= total).then_some((total, free))
    }

    fn load(&self) -> Option<f64> {
        let load: f64 = self
            .text("proc/loadavg")?
            .split_whitespace()
            .next()?
            .parse()
            .ok()?;
        (load.is_finite() && load >= 0.0).then(|| load / cores())
    }

    /// The names in a folder of `/sys`, or nothing when the folder cannot be read.
    fn names(&self, folder: &str) -> Option<Vec<String>> {
        let entries = fs::read_dir(self.root.join(folder)).ok()?;
        Some(
            entries
                .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
                .collect(),
        )
    }

    fn battery(&self) -> Battery {
        const FOLDER: &str = "sys/class/power_supply";
        let Some(names) = self.names(FOLDER) else {
            return Battery::Unknown;
        };
        let of = |name: &str, what: &str| {
            self.text(&format!("{FOLDER}/{name}/{what}"))
                .map(|text| text.trim().to_owned())
        };
        let mut lowest: Option<u8> = None;
        let mut is_used = false;
        for name in &names {
            // A mouse has a battery too, and it is not the one of this machine.
            let is_ours = of(name, "type").as_deref() == Some("Battery")
                && of(name, "scope").as_deref() != Some("Device")
                && of(name, "present").as_deref() != Some("0");
            if !is_ours {
                continue;
            }
            let percent = of(name, "capacity")
                .and_then(|text| text.parse().ok())
                .filter(|percent| *percent <= 100);
            let (Some(percent), Some(status)) = (percent, of(name, "status")) else {
                return Battery::Unknown;
            };
            match status.as_str() {
                "Discharging" => is_used = true,
                "Charging" | "Full" | "Not charging" => {}
                _ => return Battery::Unknown,
            }
            lowest = Some(lowest.map_or(percent, |other| other.min(percent)));
        }
        match lowest {
            None => Battery::None,
            Some(percent) if is_used => Battery::Battery { percent },
            Some(percent) => Battery::Mains {
                percent: Some(percent),
            },
        }
    }

    /// The busiest graphics processor. The driver of AMD writes this file, and others do not.
    fn gpu(&self) -> Option<u8> {
        const FOLDER: &str = "sys/class/drm";
        let is_card = |name: &&String| {
            name.strip_prefix("card").is_some_and(|number| {
                !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
            })
        };
        let busy = |name: &String| {
            let text = self.text(&format!("{FOLDER}/{name}/device/gpu_busy_percent"))?;
            text.trim()
                .parse()
                .ok()
                .filter(|percent: &u8| *percent <= 100)
        };
        let names = self.names(FOLDER)?;
        names.iter().filter(is_card).filter_map(busy).max()
    }

    /// The hottest zone against the limits that it names itself.
    fn heat(&self) -> Option<Level> {
        const FOLDER: &str = "sys/class/thermal";
        let mut worst = None;
        for zone in self.names(FOLDER)? {
            if !zone.starts_with("thermal_zone") {
                continue;
            }
            let of = |what: &str| self.text(&format!("{FOLDER}/{zone}/{what}"));
            let number = |what: &str| of(what)?.trim().parse::<i64>().ok();
            let Some(now) = number("temp") else {
                continue;
            };
            let mut level = Level::Normal;
            for point in 0..16 {
                let Some(kind) = of(&format!("trip_point_{point}_type")) else {
                    break;
                };
                // Some machines write 0 or less for a limit that they do not have.
                let is_over = number(&format!("trip_point_{point}_temp"))
                    .is_some_and(|limit| limit > 0 && now >= limit);
                level = match kind.trim() {
                    "critical" | "hot" if is_over => Level::Critical,
                    "passive" if is_over => level.max(Level::Warning),
                    _ => level,
                };
            }
            worst = worst.max(Some(level));
        }
        worst
    }
}

impl Sensors for Files {
    fn read(&self) -> Reading {
        let memory = self.memory();
        let percent = memory.map(|(total, free)| free.saturating_mul(100) / total);
        Reading {
            memory: percent.map(|percent| match percent {
                0..CRITICAL_PERCENT => Level::Critical,
                CRITICAL_PERCENT..WARNING_PERCENT => Level::Warning,
                _ => Level::Normal,
            }),
            memory_free_percent: percent.and_then(|percent| u8::try_from(percent).ok()),
            memory_total_bytes: memory.map(|(total, _)| total),
            load_per_core: self.load(),
            gpu_busy_percent: self.gpu(),
            battery: self.battery(),
            heat: self.heat(),
        }
    }
}
