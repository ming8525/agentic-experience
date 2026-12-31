/**
 * Where a conversation is read while it opens: it is shown before what it is about is ready, its answers drawing as it is
 * read and its opening put in above it, and none of that may move what its user is looking at.
 *
 * It stays at its end until its user scrolls away from it or uses something in it; from then on the entry at the top of what
 * they see stays where it is, whatever grows or is put in above. The browser's own scroll anchoring does not hold at the very
 * top, and not every browser has it, so it is off meanwhile.
 */

/** The entries a place is held by: the innermost, as an exchange may be longer than what is seen of it. */
const ENTRIES = ":scope > li, .chat-exchange-entries > li";

export interface ReadingPlace {
  /** The entries changed: those there now are watched as they grow. */
  watch(): void;
  /** What is said next is followed as ever. */
  end(): void;
}

export function holdReadingPlace(log: HTMLElement): ReadingPlace {
  let following = true;
  let anchor: { readonly entry: Element; readonly top: number } | undefined;
  let last = log.scrollTop;

  const topOf = (entry: Element) => entry.getBoundingClientRect().top - log.getBoundingClientRect().top;

  /** The entry at the top of what is seen, or the first, and where it is. */
  function remember(): void {
    const entries = [...log.querySelectorAll(ENTRIES)];
    const entry = entries.filter((each) => topOf(each) <= 0).at(-1) ?? entries[0];
    anchor = entry && { entry, top: topOf(entry) };
  }

  function settle(): void {
    // Put away, it has no place to hold.
    if (log.clientHeight === 0) return;
    if (following) log.scrollTop = log.scrollHeight;
    else if (anchor?.entry.isConnected) log.scrollTop += topOf(anchor.entry) - anchor.top;
    last = log.scrollTop;
  }

  function scrolled(): void {
    const now = log.scrollTop;
    if (now === last || log.clientHeight === 0) return;
    following = log.scrollHeight - log.clientHeight - now < 2 || (following && now > last);
    last = now;
    remember();
  }

  /** Something in it is about to be used, as an answer unfolded: what grows below it moves nothing. */
  function used(): void {
    following = false;
    remember();
  }

  const observer = new ResizeObserver(settle);
  log.style.overflowAnchor = "none";
  log.addEventListener("scroll", scrolled, { passive: true });
  log.addEventListener("pointerdown", used, true);
  log.addEventListener("keydown", used, true);

  return {
    watch() {
      for (const child of log.children) observer.observe(child);
      settle();
    },
    end() {
      observer.disconnect();
      log.style.overflowAnchor = "";
      log.removeEventListener("scroll", scrolled);
      log.removeEventListener("pointerdown", used, true);
      log.removeEventListener("keydown", used, true);
    },
  };
}
