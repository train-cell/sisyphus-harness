//! Pulls the host out of simple http and https URLs.

pub fn host_of(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"))?;
    let end = rest.find('/')?;
    Some(&rest[..end])
}
