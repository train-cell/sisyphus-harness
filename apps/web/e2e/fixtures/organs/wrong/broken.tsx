/** A plugin with a mistake that nobody has seen: it must not take the Studio with it. */
export default function Broken(): never {
  throw new Error("the plugin has a mistake");
}
