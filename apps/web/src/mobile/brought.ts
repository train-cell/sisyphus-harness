/**
 * The four words that the picture on the Devices page brings (plan Appendix C "One-time QR pairing"). They stand behind the `#` of the
 * address, which a browser sends to nobody, and they go out of the address at once, so no history and no bookmark keeps them. They are the
 * words that a person could type: they count once and for two minutes. The person still presses the button.
 */
const FOUR_WORDS = /^#[a-z]{2,20}(?:-[a-z]{2,20}){3}$/;

export function takeWords(): string | null {
  const { hash, pathname } = window.location;
  if (hash === "") return null;
  window.history.replaceState(null, "", pathname);
  return FOUR_WORDS.test(hash) ? hash.slice(1).replaceAll("-", " ") : null;
}
