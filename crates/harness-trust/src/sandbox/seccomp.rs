//! The seccomp program for Linux: which system calls a program in the sandbox cannot use at all.
//!
//! `bwrap` takes the finished program from an open file. It is built here number by number, so it can be tested on every
//! system, also on one without seccomp. The numbers are those of the kernel, as in the crate `libc`.

/// A processor with its own numbers for system calls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Architecture {
    X86_64,
    Aarch64,
}

impl Architecture {
    #[must_use]
    pub fn of_this_machine() -> Option<Self> {
        match std::env::consts::ARCH {
            "x86_64" => Some(Self::X86_64),
            "aarch64" => Some(Self::Aarch64),
            _ => None,
        }
    }

    /// `AUDIT_ARCH_*`
    const fn mark(self) -> u32 {
        match self {
            Self::X86_64 => 0xC000_003E,
            Self::Aarch64 => 0xC000_00B7,
        }
    }

    const fn pick(self, numbers: (u32, u32)) -> u32 {
        match self {
            Self::X86_64 => numbers.0,
            Self::Aarch64 => numbers.1,
        }
    }
}

/// A call that one of the two processors does not have.
const NONE: u32 = u32::MAX;
/// Calls that are refused, with their numbers on x86_64 and aarch64.
pub const REFUSED: [(&str, (u32, u32)); 58] = [
    // Reading and changing other processes.
    ("ptrace", (101, 117)),
    ("process_vm_readv", (310, 270)),
    ("process_vm_writev", (311, 271)),
    ("kcmp", (312, 272)),
    ("pidfd_open", (434, 434)),
    ("pidfd_getfd", (438, 438)),
    // Other namespaces and mounts: the way out of the sandbox.
    ("unshare", (272, 97)),
    ("setns", (308, 268)),
    ("mount", (165, 40)),
    ("umount2", (166, 39)),
    ("pivot_root", (155, 41)),
    ("chroot", (161, 51)),
    ("open_tree", (428, 428)),
    ("move_mount", (429, 429)),
    ("fsopen", (430, 430)),
    ("fsconfig", (431, 431)),
    ("fsmount", (432, 432)),
    ("fspick", (433, 433)),
    ("mount_setattr", (442, 442)),
    ("open_by_handle_at", (304, 265)),
    ("name_to_handle_at", (303, 264)),
    // Large parts of the kernel that a build or a test does not need.
    ("bpf", (321, 280)),
    ("perf_event_open", (298, 241)),
    ("userfaultfd", (323, 282)),
    ("io_uring_setup", (425, 425)),
    ("io_uring_enter", (426, 426)),
    ("io_uring_register", (427, 427)),
    ("fanotify_init", (300, 262)),
    ("move_pages", (279, 239)),
    ("lookup_dcookie", (212, 18)),
    ("nfsservctl", (180, 42)),
    ("personality", (135, 92)),
    ("modify_ldt", (154, NONE)),
    ("uselib", (134, NONE)),
    ("_sysctl", (156, NONE)),
    // Keys of the kernel.
    ("add_key", (248, 217)),
    ("request_key", (249, 218)),
    ("keyctl", (250, 219)),
    // The machine itself.
    ("init_module", (175, 105)),
    ("finit_module", (313, 273)),
    ("delete_module", (176, 106)),
    ("kexec_load", (246, 104)),
    ("kexec_file_load", (320, 294)),
    ("reboot", (169, 142)),
    ("swapon", (167, 224)),
    ("swapoff", (168, 225)),
    ("acct", (163, 89)),
    ("settimeofday", (164, 170)),
    ("clock_settime", (227, 112)),
    ("clock_adjtime", (305, 266)),
    ("adjtimex", (159, 171)),
    ("iopl", (172, NONE)),
    ("ioperm", (173, NONE)),
    ("quotactl", (179, 60)),
    ("quotactl_fd", (443, 443)),
    ("syslog", (103, 116)),
    ("vhangup", (153, 58)),
    ("sethostname", (170, 161)),
];
const CLONE: (u32, u32) = (56, 220);
const CLONE3: (u32, u32) = (435, 435);
const SOCKET: (u32, u32) = (41, 198);
const IOCTL: (u32, u32) = (16, 29);
/// All `CLONE_NEW*` flags.
const NEW_NAMESPACES: u32 = 0x7E02_0080;
/// `AF_UNIX`, `AF_INET`, `AF_INET6`. The network of the sandbox has nothing but its own loopback address.
const FAMILIES: [u32; 3] = [1, 2, 10];
/// Requests that write into the terminal of the caller: `TIOCSTI`, `TIOCLINUX`.
const TERMINAL: [u32; 2] = [0x5412, 0x541C];
/// Numbers from here on belong to the x32 form of x86_64, which has a second name for every call.
const X32: u32 = 0x4000_0000;

// The answers and the few instructions of the filter machine that are needed.
const ALLOW: u32 = 0x7FFF_0000;
const KILL: u32 = 0x8000_0000;
const ERROR: u32 = 0x0005_0000;
const EPERM: u32 = 1;
const ENOSYS: u32 = 38;
const EAFNOSUPPORT: u32 = 97;
const LOAD: u16 = 0x20;
const EQUAL: u16 = 0x15;
const AT_LEAST: u16 = 0x35;
const HAS_BITS: u16 = 0x45;
const RETURN: u16 = 0x06;
// Places in `struct seccomp_data`: the number of the call, the processor, the lower halves of the first two arguments.
const NUMBER: u32 = 0;
const PROCESSOR: u32 = 4;
const FIRST: u32 = 16;
const SECOND: u32 = 24;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Instruction {
    code: u16,
    then: u8,
    otherwise: u8,
    value: u32,
}

const fn step(code: u16, then: u8, otherwise: u8, value: u32) -> Instruction {
    Instruction {
        code,
        then,
        otherwise,
        value,
    }
}

fn instructions(architecture: Architecture) -> Vec<Instruction> {
    let answer = |value| step(RETURN, 0, 0, value);
    let refuse = |error| answer(ERROR | error);
    let mut all = vec![
        // The numbers mean nothing on another processor, so there a call ends the program.
        step(LOAD, 0, 0, PROCESSOR),
        step(EQUAL, 1, 0, architecture.mark()),
        answer(KILL),
        step(LOAD, 0, 0, NUMBER),
    ];
    if architecture == Architecture::X86_64 {
        all.extend([step(AT_LEAST, 0, 1, X32), refuse(ENOSYS)]);
    }
    for (_, numbers) in REFUSED {
        let number = architecture.pick(numbers);
        if number != NONE {
            all.extend([step(EQUAL, 0, 1, number), refuse(EPERM)]);
        }
    }
    // The arguments of `clone3` lie in memory, where a filter cannot look. Programs then use `clone`.
    all.extend([step(EQUAL, 0, 1, architecture.pick(CLONE3)), refuse(ENOSYS)]);
    all.extend([
        step(EQUAL, 0, 4, architecture.pick(CLONE)),
        step(LOAD, 0, 0, FIRST),
        step(HAS_BITS, 0, 1, NEW_NAMESPACES),
        refuse(EPERM),
        answer(ALLOW),
    ]);
    all.extend([
        step(EQUAL, 0, 6, architecture.pick(SOCKET)),
        step(LOAD, 0, 0, FIRST),
        step(EQUAL, 2, 0, FAMILIES[0]),
        step(EQUAL, 1, 0, FAMILIES[1]),
        step(EQUAL, 0, 1, FAMILIES[2]),
        answer(ALLOW),
        refuse(EAFNOSUPPORT),
    ]);
    all.extend([
        step(EQUAL, 0, 4, architecture.pick(IOCTL)),
        step(LOAD, 0, 0, SECOND),
        step(EQUAL, 1, 0, TERMINAL[0]),
        step(EQUAL, 0, 1, TERMINAL[1]),
        refuse(EPERM),
    ]);
    all.push(answer(ALLOW));
    all
}

/// The program in the form of the kernel: eight bytes for each instruction, in the order of the machine.
#[must_use]
pub fn program(architecture: Architecture) -> Vec<u8> {
    let mut bytes = Vec::new();
    for instruction in instructions(architecture) {
        bytes.extend(instruction.code.to_ne_bytes());
        bytes.extend([instruction.then, instruction.otherwise]);
        bytes.extend(instruction.value.to_ne_bytes());
    }
    bytes
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A small machine for the instructions above, written after the description of the kernel (`bpf.h`): a jump counts from
    /// the next instruction, and a program must end with an answer.
    fn answer(bytes: &[u8], architecture: u32, number: u32, arguments: [u64; 2]) -> u32 {
        let mut data = Vec::new();
        data.extend(number.to_ne_bytes());
        data.extend(architecture.to_ne_bytes());
        data.extend(0u64.to_ne_bytes());
        arguments
            .iter()
            .for_each(|argument| data.extend(argument.to_ne_bytes()));
        let steps = bytes.as_chunks::<8>().0;
        let (mut at, mut register) = (0, 0u32);
        loop {
            let step = steps[at];
            let code = u16::from_ne_bytes([step[0], step[1]]);
            let value = u32::from_ne_bytes([step[4], step[5], step[6], step[7]]);
            at += 1;
            let holds = match code {
                0x20 => {
                    let from = value as usize;
                    register = u32::from_ne_bytes(data[from..from + 4].try_into().unwrap());
                    continue;
                }
                0x06 => return value,
                0x15 => register == value,
                0x35 => register >= value,
                0x45 => register & value != 0,
                other => {
                    panic!("an instruction that the kernel does not get from here: {other:#x}")
                }
            };
            at += usize::from(if holds { step[2] } else { step[3] });
        }
    }

    const BOTH: [Architecture; 2] = [Architecture::X86_64, Architecture::Aarch64];

    #[test]
    fn dangerous_calls_are_refused_and_everyday_calls_are_not() {
        for architecture in BOTH {
            let program = program(architecture);
            let ask = |number, arguments| answer(&program, architecture.mark(), number, arguments);
            for (name, numbers) in REFUSED {
                let number = architecture.pick(numbers);
                if number != NONE {
                    assert_eq!(ask(number, [0, 0]), ERROR | EPERM, "{name}");
                }
            }
            assert_eq!(ask(architecture.pick(CLONE3), [0, 0]), ERROR | ENOSYS);
            // read, write, openat, execve, wait4, kill
            for numbers in [(0, 63), (1, 64), (257, 56), (59, 221), (61, 260), (62, 129)] {
                assert_eq!(
                    ask(architecture.pick(numbers), [0, 0]),
                    ALLOW,
                    "{numbers:?}"
                );
            }
        }
    }

    #[test]
    fn a_new_process_is_allowed_and_a_new_namespace_is_not() {
        for architecture in BOTH {
            let program = program(architecture);
            let clone = |flags| {
                answer(
                    &program,
                    architecture.mark(),
                    architecture.pick(CLONE),
                    [flags, 0],
                )
            };
            // What `fork` and a new thread use.
            for flags in [0x0120_0011, 0x003D_0F00] {
                assert_eq!(clone(flags), ALLOW, "{flags:#x}");
            }
            // Time, mount, control group, host name, messages, user, process, network.
            for flag in [
                0x80,
                0x0002_0000,
                0x0200_0000,
                0x0400_0000,
                0x0800_0000,
                0x1000_0000,
                0x2000_0000,
                0x4000_0000,
            ] {
                assert_eq!(clone(0x11 | flag), ERROR | EPERM, "{flag:#x}");
            }
        }
    }

    #[test]
    fn only_sockets_of_the_sandbox_itself_can_be_made() {
        for architecture in BOTH {
            let program = program(architecture);
            let socket = |family| {
                answer(
                    &program,
                    architecture.mark(),
                    architecture.pick(SOCKET),
                    [family, 1],
                )
            };
            for family in [1, 2, 10] {
                assert_eq!(socket(family), ALLOW, "{family}");
            }
            // Netlink, packets, bluetooth, the host of a virtual machine, cryptography.
            for family in [0, 16, 17, 31, 38, 40] {
                assert_eq!(socket(family), ERROR | EAFNOSUPPORT, "{family}");
            }
            let ioctl = |request| {
                answer(
                    &program,
                    architecture.mark(),
                    architecture.pick(IOCTL),
                    [0, request],
                )
            };
            assert_eq!(
                [ioctl(0x5412), ioctl(0x541C), ioctl(0x5401)],
                [ERROR | EPERM, ERROR | EPERM, ALLOW]
            );
        }
    }

    #[test]
    fn a_call_under_another_name_is_no_way_around() {
        let program = program(Architecture::X86_64);
        // 32-bit calls have other numbers, and x32 calls have a second set.
        assert_eq!(answer(&program, 0x4000_0003, 26, [0, 0]), KILL);
        assert_eq!(
            answer(&program, Architecture::Aarch64.mark(), 117, [0, 0]),
            KILL
        );
        assert_eq!(
            answer(&program, Architecture::X86_64.mark(), X32 | 101, [0, 0]),
            ERROR | ENOSYS
        );
        assert!(program.len().is_multiple_of(8) && program.len() / 8 < 4096);
    }

    #[test]
    fn no_call_is_listed_twice() {
        for architecture in BOTH {
            let mut numbers: Vec<u32> = REFUSED
                .iter()
                .map(|(_, numbers)| architecture.pick(*numbers))
                .filter(|number| *number != NONE)
                .collect();
            let count = numbers.len();
            numbers.sort_unstable();
            numbers.dedup();
            assert_eq!(numbers.len(), count);
        }
    }
}
