/**
 * Reads of one value that may be out at once, such as the one a screen
 * starts with and the one after a web page changed the value: what a read
 * brings is taken unless that of a later one was. The user's own change
 * comes after every read begun before it was saved.
 */
export function readOrder() {
  let begun = 0;
  let taken = 0;
  return {
    begin() {
      const read = ++begun;
      return {
        /** Whether to take what the read brought. */
        take(): boolean {
          if (read <= taken) return false;
          taken = read;
          return true;
        },
        /** Whether the read's failure still says something. */
        isLast: () => read === begun && read > taken,
      };
    },
    /** The value was changed here: the reads still out are older. */
    changed() {
      taken = begun;
    },
  };
}
