use crate::case_report::report;
use app::host_of;

pub fn cases() {
    report("host_of \"https://example.com\"", || host_of("https://example.com"));
    report("host_of \"http://a.b:8080/x\"", || host_of("http://a.b:8080/x"));
    report("host_of \"ftp://x\"", || host_of("ftp://x"));
    report("host_of \"example.com\"", || host_of("example.com"));
    report("host_of \"https:/example.com\"", || host_of("https:/example.com"));
    report("host_of \"httpsx://a\"", || host_of("httpsx://a"));
    report("host_of \"http://example.com\"", || host_of("http://example.com"));
    report("host_of \"http://a\"", || host_of("http://a"));
    report("host_of \"https://a.b/c/d\"", || host_of("https://a.b/c/d"));
    report("host_of \"https://a.b//c\"", || host_of("https://a.b//c"));
    report("host_of \"https://example.com/\"", || host_of("https://example.com/"));
    report("host_of \"http://x.y/\"", || host_of("http://x.y/"));
    report("host_of \"https://a\"", || host_of("https://a"));
    report("host_of \"http://b/\"", || host_of("http://b/"));
    report("host_of \"https://παράδειγμα.gr/σελίδα\"", || host_of("https://παράδειγμα.gr/σελίδα"));
    report("host_of \"https://παράδειγμα.gr\"", || host_of("https://παράδειγμα.gr"));
    report("host_of \"https://example.com/docs\"", || host_of("https://example.com/docs"));
    report("host_of \"http://a.b:1/x\"", || host_of("http://a.b:1/x"));
    report("host_of \"http://[::1]:8080/x\"", || host_of("http://[::1]:8080/x"));
    report("host_of \"https://a-very-long-host-name.example.org/path\"", || host_of("https://a-very-long-host-name.example.org/path"));
    report("host_of \"https://12345/x\"", || host_of("https://12345/x"));
    report("host_of \"https://a.b?x=1\"", || host_of("https://a.b?x=1"));
    report("host_of \"https://a.b#frag\"", || host_of("https://a.b#frag"));
    report("host_of \"https://a.b?x=1/path\"", || host_of("https://a.b?x=1/path"));
    report("host_of \"https://a.b#x/y\"", || host_of("https://a.b#x/y"));
    report("host_of \"https://www.example.com\"", || host_of("https://www.example.com"));
    report("host_of \"https://\"", || host_of("https://"));
    report("https://example.com twice and https://a.b/c", || vec![host_of("https://example.com"), host_of("https://example.com"), host_of("https://a.b/c")]);
}
