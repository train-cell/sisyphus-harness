//! Room on the machine: a person goes first, and background work waits when there is no room or when nobody can say.
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

use harness_guards::Code;
use harness_guards::pressure::linux::Files;
use harness_guards::pressure::{
    self, Battery, Level, Reading, Reason, Sensors, allow_background, reasons,
};
use std::fs;
use std::path::Path;

const FREE: Reading = Reading {
    memory: Some(Level::Normal),
    memory_free_percent: Some(60),
    memory_total_bytes: Some(1 << 34),
    load_per_core: Some(0.3),
    gpu_busy_percent: Some(10),
    battery: Battery::None,
    heat: Some(Level::Normal),
};

#[test]
fn with_room_background_work_runs_and_a_person_goes_first() {
    allow_background(&FREE, 0).unwrap();
    let error = allow_background(&FREE, 1).unwrap_err();
    assert_eq!(error.code(), Code::Paused);
    assert!(error.message().contains("foreground"), "{error}");
}

#[test]
fn every_lack_of_room_stops_it_and_so_does_every_gap_in_what_is_known() {
    let with = |change: &dyn Fn(&mut Reading)| {
        let mut reading = FREE;
        change(&mut reading);
        reasons(&reading, 0)
    };
    assert_eq!(with(&|r| r.memory = Some(Level::Warning)), [Reason::Memory]);
    assert_eq!(
        with(&|r| r.memory = Some(Level::Critical)),
        [Reason::Memory]
    );
    assert_eq!(with(&|r| r.memory = None), [Reason::MemoryUnknown]);
    assert_eq!(with(&|r| r.load_per_core = Some(0.99)), []);
    assert_eq!(with(&|r| r.load_per_core = Some(1.0)), [Reason::Load]);
    assert_eq!(with(&|r| r.load_per_core = None), [Reason::LoadUnknown]);
    assert_eq!(
        with(&|r| r.load_per_core = Some(f64::NAN)),
        [Reason::LoadUnknown]
    );
    assert_eq!(with(&|r| r.battery = Battery::Battery { percent: 20 }), []);
    assert_eq!(
        with(&|r| r.battery = Battery::Battery { percent: 19 }),
        [Reason::Battery]
    );
    assert_eq!(
        with(&|r| r.battery = Battery::Mains { percent: Some(3) }),
        []
    );
    assert_eq!(
        with(&|r| r.battery = Battery::Unknown),
        [Reason::BatteryUnknown]
    );
    assert_eq!(with(&|r| r.heat = Some(Level::Warning)), [Reason::Heat]);
    assert_eq!(with(&|r| r.gpu_busy_percent = Some(79)), []);
    assert_eq!(with(&|r| r.gpu_busy_percent = Some(80)), [Reason::Gpu]);
    // Many machines have no such sensors.
    assert_eq!(with(&|r| r.heat = None), []);
    assert_eq!(with(&|r| r.gpu_busy_percent = None), []);
}

/// A system folder of a Linux machine, written by the test.
struct Machine(tempfile::TempDir);

impl Machine {
    fn new() -> Self {
        let machine = Self(tempfile::tempdir().unwrap());
        machine.put(
            "proc/meminfo",
            "MemTotal:       16384000 kB\nMemFree:          100000 kB\nMemAvailable:    8192000 kB\nBuffers: 1 kB\n",
        );
        machine.put("proc/loadavg", "0.00 0.05 0.01 1/500 12345\n");
        fs::create_dir_all(machine.0.path().join("sys/class/power_supply")).unwrap();
        machine
    }

    fn put(&self, name: &str, text: &str) {
        let path = self.0.path().join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn battery(&self, name: &str, percent: &str, status: &str) {
        let folder = format!("sys/class/power_supply/{name}");
        self.put(&format!("{folder}/type"), "Battery\n");
        self.put(&format!("{folder}/capacity"), &format!("{percent}\n"));
        self.put(&format!("{folder}/status"), &format!("{status}\n"));
    }

    fn read(&self) -> Reading {
        Files::below(self.0.path()).read()
    }
}

#[test]
fn a_linux_server_is_read_from_its_files() {
    let read = Machine::new().read();
    assert_eq!(read.memory, Some(Level::Normal));
    assert_eq!(read.memory_free_percent, Some(50));
    assert_eq!(read.memory_total_bytes, Some(16_384_000 * 1024));
    assert_eq!(read.load_per_core, Some(0.0));
    assert_eq!(read.battery, Battery::None);
    assert_eq!(read.heat, None);
    assert_eq!(reasons(&read, 0), []);
}

#[test]
fn the_memory_of_linux_has_three_levels_and_a_strange_file_has_none() {
    for (available, level) in [
        ("1638400", Some(Level::Normal)),
        ("1638399", Some(Level::Warning)),
        ("819199", Some(Level::Critical)),
        ("0", Some(Level::Critical)),
        ("99999999999", None),
        ("-5", None),
        ("18446744073709551615", None),
    ] {
        let machine = Machine::new();
        machine.put(
            "proc/meminfo",
            &format!("MemTotal: 16384000 kB\nMemAvailable: {available} kB\n"),
        );
        assert_eq!(machine.read().memory, level, "{available}");
    }
    let machine = Machine::new();
    machine.put("proc/meminfo", "MemTotal: 0 kB\nMemAvailable: 0 kB\n");
    assert_eq!(machine.read().memory, None);
}

#[test]
fn the_battery_of_linux_is_the_one_of_the_machine() {
    let machine = Machine::new();
    machine.put("sys/class/power_supply/AC/type", "Mains\n");
    machine.battery("hidpp_battery_0", "5", "Discharging");
    machine.put("sys/class/power_supply/hidpp_battery_0/scope", "Device\n");
    assert_eq!(machine.read().battery, Battery::None);
    machine.battery("BAT0", "80", "Discharging");
    assert_eq!(machine.read().battery, Battery::Battery { percent: 80 });
    machine.battery("BAT1", "11", "Not charging");
    assert_eq!(machine.read().battery, Battery::Battery { percent: 11 });
    machine.battery("BAT0", "80", "Charging");
    assert_eq!(machine.read().battery, Battery::Mains { percent: Some(11) });
    for (percent, status) in [("101", "Full"), ("x", "Full"), ("50", "Unknown"), ("", "")] {
        machine.battery("BAT0", percent, status);
        assert_eq!(
            machine.read().battery,
            Battery::Unknown,
            "{percent} {status}"
        );
    }
    let bare = tempfile::tempdir().unwrap();
    let read = Files::below(bare.path()).read();
    assert_eq!(read.battery, Battery::Unknown);
    assert_eq!(
        reasons(&read, 0),
        [
            Reason::MemoryUnknown,
            Reason::LoadUnknown,
            Reason::BatteryUnknown
        ]
    );
}

#[test]
fn heat_is_measured_against_the_limits_of_the_zone() {
    let machine = Machine::new();
    let zone = |name: &str, what: &str, text: &str| {
        machine.put(&format!("sys/class/thermal/{name}/{what}"), text);
    };
    for (point, kind, limit) in [
        (0, "passive", "85000"),
        (1, "critical", "100000"),
        (2, "hot", "0"),
    ] {
        zone("thermal_zone0", &format!("trip_point_{point}_type"), kind);
        zone("thermal_zone0", &format!("trip_point_{point}_temp"), limit);
    }
    zone("thermal_zone1", "temp", "20000\n");
    for (temperature, level) in [
        ("40000\n", Level::Normal),
        ("85000\n", Level::Warning),
        ("100000\n", Level::Critical),
    ] {
        zone("thermal_zone0", "temp", temperature);
        assert_eq!(machine.read().heat, Some(level));
    }
}

#[test]
fn the_busiest_graphics_processor_counts() {
    let machine = Machine::new();
    assert_eq!(machine.read().gpu_busy_percent, None);
    for (card, percent) in [
        ("card0", "12\n"),
        ("card1", "91\n"),
        ("card1-DP-1", "100\n"),
    ] {
        machine.put(
            &format!("sys/class/drm/{card}/device/gpu_busy_percent"),
            percent,
        );
    }
    assert_eq!(machine.read().gpu_busy_percent, Some(91));
    assert_eq!(reasons(&machine.read(), 0), [Reason::Gpu]);
    machine.put("sys/class/drm/card1/device/gpu_busy_percent", "101\n");
    assert_eq!(machine.read().gpu_busy_percent, Some(12));
}

#[test]
fn this_machine_answers() {
    let read = pressure::of_this_machine().read();
    println!("{read:?}");
    if cfg!(target_os = "macos") {
        assert!(read.memory.is_some());
        assert!(read.memory_total_bytes.unwrap() >= 1 << 30);
        assert!(read.memory_free_percent.unwrap() <= 100);
        assert_ne!(read.battery, Battery::Unknown);
        // A Mac in a virtual machine may have no graphics processor that tells its load.
        assert!(read.gpu_busy_percent.is_none_or(|percent| percent <= 100));
    }
    if cfg!(any(target_os = "macos", target_os = "linux")) {
        assert!(read.load_per_core.unwrap() >= 0.0);
    } else {
        assert!(!Path::new("/proc").exists());
    }
}
