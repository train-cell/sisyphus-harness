//! The sensors of macOS. All of them are questions to the system in this process: no other program is started.

use super::{Battery, Level, Reading, Sensors, cores};

#[derive(Debug)]
pub(super) struct Mac;

impl Sensors for Mac {
    fn read(&self) -> Reading {
        Reading {
            // The kernel's own opinion, the one that decides which programs it stops first.
            memory: match system::number(c"kern.memorystatus_vm_pressure_level") {
                Some(1) => Some(Level::Normal),
                Some(2) => Some(Level::Warning),
                Some(4) => Some(Level::Critical),
                _ => None,
            },
            memory_free_percent: system::number(c"kern.memorystatus_level")
                .and_then(|percent| u8::try_from(percent).ok())
                .filter(|percent| *percent <= 100),
            memory_total_bytes: system::number(c"hw.memsize"),
            load_per_core: system::load().map(|load| load / cores()),
            gpu_busy_percent: system::gpu()
                .and_then(|percent| u8::try_from(percent).ok())
                .filter(|percent| *percent <= 100),
            battery: system::battery(),
            heat: match system::heat() {
                Some(0) => Some(Level::Normal),
                Some(1) => Some(Level::Warning),
                Some(2..=4) => Some(Level::Critical),
                _ => None,
            },
        }
    }
}

#[allow(
    unsafe_code,
    reason = "Only the system knows its memory pressure, its power source, its heat and its graphics processor, and no crate of the project asks \
              for them. Every call reads. Every text is a constant that ends with a zero byte. Every object that a `Copy` \
              function gives is released once, and what is read out of it is used before that."
)]
mod system {
    use super::Battery;
    use std::ffi::{CStr, c_char, c_double, c_int, c_long, c_void};
    use std::ptr;

    type Object = *const c_void;

    unsafe extern "C" {
        fn sysctlbyname(
            name: *const c_char,
            old: *mut c_void,
            old_length: *mut usize,
            new: *const c_void,
            new_length: usize,
        ) -> c_int;
        fn getloadavg(loads: *mut c_double, count: c_int) -> c_int;
        fn notify_register_check(name: *const c_char, token: *mut c_int) -> u32;
        fn notify_get_state(token: c_int, state: *mut u64) -> u32;
        fn notify_cancel(token: c_int) -> u32;
    }

    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFRelease(object: Object);
        fn CFArrayGetCount(array: Object) -> c_long;
        fn CFArrayGetValueAtIndex(array: Object, index: c_long) -> Object;
        fn CFDictionaryGetValue(dictionary: Object, key: Object) -> Object;
        fn CFStringCreateWithCString(
            allocator: Object,
            text: *const c_char,
            encoding: u32,
        ) -> Object;
        fn CFEqual(one: Object, other: Object) -> u8;
        fn CFGetTypeID(object: Object) -> usize;
        fn CFNumberGetTypeID() -> usize;
        fn CFDictionaryGetTypeID() -> usize;
        fn CFNumberGetValue(number: Object, kind: c_long, value: *mut c_void) -> u8;
    }

    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOPSCopyPowerSourcesInfo() -> Object;
        fn IOPSCopyPowerSourcesList(blob: Object) -> Object;
        fn IOPSGetPowerSourceDescription(blob: Object, source: Object) -> Object;
        fn IOServiceMatching(name: *const c_char) -> Object;
        fn IOServiceGetMatchingServices(port: u32, matching: Object, found: *mut u32) -> c_int;
        fn IOIteratorNext(iterator: u32) -> u32;
        fn IOObjectRelease(object: u32) -> c_int;
        fn IORegistryEntryCreateCFProperty(
            entry: u32,
            key: Object,
            allocator: Object,
            options: u32,
        ) -> Object;
    }

    const UTF8: u32 = 0x0800_0100;
    /// `kCFNumberSInt64Type`
    const SIGNED_64: c_long = 4;

    /// A number of the kernel, of 4 or of 8 bytes.
    pub(super) fn number(name: &CStr) -> Option<u64> {
        let mut bytes = [0_u8; 8];
        let mut length = bytes.len();
        let done = unsafe {
            sysctlbyname(
                name.as_ptr(),
                bytes.as_mut_ptr().cast(),
                &raw mut length,
                ptr::null(),
                0,
            )
        };
        match (done, length) {
            (0, 4) => {
                let half = [bytes[0], bytes[1], bytes[2], bytes[3]];
                u64::try_from(i32::from_ne_bytes(half)).ok()
            }
            (0, 8) => Some(u64::from_ne_bytes(bytes)),
            _ => None,
        }
    }

    /// The load of the last minute.
    pub(super) fn load() -> Option<f64> {
        let mut loads = [0.0; 1];
        let count = unsafe { getloadavg(loads.as_mut_ptr(), 1) };
        (count == 1 && loads[0].is_finite() && loads[0] >= 0.0).then_some(loads[0])
    }

    /// `kOSThermalNotificationPressureLevelName`: 0 nominal, 1 moderate, 2 heavy, 3 trapping, 4 sleeping.
    pub(super) fn heat() -> Option<u64> {
        let (mut token, mut state) = (0, 0);
        unsafe {
            if notify_register_check(
                c"com.apple.system.thermalpressurelevel".as_ptr(),
                &raw mut token,
            ) != 0
            {
                return None;
            }
            let done = notify_get_state(token, &raw mut state);
            notify_cancel(token);
            (done == 0).then_some(state)
        }
    }

    /// An object that this program has to release.
    struct Owned(Object);

    impl Owned {
        fn of(object: Object) -> Option<Self> {
            (!object.is_null()).then_some(Self(object))
        }

        fn text(text: &CStr) -> Option<Self> {
            Self::of(unsafe { CFStringCreateWithCString(ptr::null(), text.as_ptr(), UTF8) })
        }
    }

    impl Drop for Owned {
        fn drop(&mut self) {
            unsafe { CFRelease(self.0) }
        }
    }

    /// The value of a key. It lives as long as its dictionary.
    fn value(dictionary: Object, key: &CStr) -> Option<Object> {
        let key = Owned::text(key)?;
        let value = unsafe { CFDictionaryGetValue(dictionary, key.0) };
        (!value.is_null()).then_some(value)
    }

    fn is_text(dictionary: Object, key: &CStr, text: &CStr) -> Option<bool> {
        let (found, text) = (value(dictionary, key)?, Owned::text(text)?);
        Some(unsafe { CFEqual(found, text.0) } != 0)
    }

    fn integer(dictionary: Object, key: &CStr) -> Option<i64> {
        let found = value(dictionary, key)?;
        let mut number = 0_i64;
        let done = unsafe {
            CFGetTypeID(found) == CFNumberGetTypeID()
                && CFNumberGetValue(found, SIGNED_64, (&raw mut number).cast()) != 0
        };
        done.then_some(number)
    }

    /// An entry of the device tree, or a list of them, that this program has to release. 0 is none.
    struct Entry(u32);

    impl Drop for Entry {
        fn drop(&mut self) {
            if self.0 != 0 {
                unsafe { IOObjectRelease(self.0) };
            }
        }
    }

    /// How busy the busiest graphics processor is, in percent. Its driver writes this number, and no header promises it.
    pub(super) fn gpu() -> Option<i64> {
        let key = Owned::text(c"PerformanceStatistics")?;
        let mut found = 0;
        // The call takes over the description of what is looked for.
        let done = unsafe {
            IOServiceGetMatchingServices(
                0,
                IOServiceMatching(c"IOAccelerator".as_ptr()),
                &raw mut found,
            )
        };
        if done != 0 {
            return None;
        }
        let (all, mut busiest) = (Entry(found), None);
        loop {
            let one = Entry(unsafe { IOIteratorNext(all.0) });
            if one.0 == 0 {
                return busiest;
            }
            let numbers =
                Owned::of(unsafe { IORegistryEntryCreateCFProperty(one.0, key.0, ptr::null(), 0) });
            let busy = numbers
                .filter(|numbers| unsafe { CFGetTypeID(numbers.0) == CFDictionaryGetTypeID() })
                .and_then(|numbers| integer(numbers.0, c"Device Utilization %"));
            busiest = busiest.max(busy);
        }
    }

    /// The battery inside this machine. A battery of a mouse or of a UPS is another kind of source.
    pub(super) fn battery() -> Battery {
        let sources = || {
            let blob = Owned::of(unsafe { IOPSCopyPowerSourcesInfo() })?;
            let list = Owned::of(unsafe { IOPSCopyPowerSourcesList(blob.0) })?;
            let count = unsafe { CFArrayGetCount(list.0) };
            for index in 0..count {
                let source = unsafe {
                    IOPSGetPowerSourceDescription(blob.0, CFArrayGetValueAtIndex(list.0, index))
                };
                if source.is_null() || is_text(source, c"Type", c"InternalBattery") != Some(true) {
                    continue;
                }
                let is_used = is_text(source, c"Power Source State", c"Battery Power")?;
                let (now, full) = (
                    integer(source, c"Current Capacity")?,
                    integer(source, c"Max Capacity")?,
                );
                let percent = now.checked_mul(100)?.checked_div(full)?;
                let percent = u8::try_from(percent)
                    .ok()
                    .filter(|percent| *percent <= 100)?;
                return Some(if is_used {
                    Battery::Battery { percent }
                } else {
                    Battery::Mains {
                        percent: Some(percent),
                    }
                });
            }
            Some(Battery::None)
        };
        sources().unwrap_or(Battery::Unknown)
    }
}
