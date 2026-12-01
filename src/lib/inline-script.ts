/**
 * Text placed inside an HTML `<script>` element. Script content is raw text:
 * the element ends at the first `</script` followed by whitespace, `/` or
 * `>`, unless the tokenizer is in its "double escaped" state, which a
 * `<!--` followed by `<script` enters and only `-->` leaves. There
 * `</script>` does not end the element, so the rest of the page becomes
 * script text.
 *
 * Kept free of imports so the server, the build and the browser share it.
 */

/**
 * JavaScript `code` as the body of a classic or module script element, with
 * the same meaning.
 *
 * - `</script` becomes `<\/script`, keeping the name's case: `\/` reads as
 *   `/` in a string, an untagged template and a regular expression in every
 *   flag mode. Only a tagged template's raw text (`String.raw`) still shows
 *   the backslash; no escaping can hide the sequence from a raw template.
 * - A `<!--` anywhere may leave the tokenizer escaped or double escaped at
 *   the end of the code, so a final `//-->` line returns it to plain script
 *   data before the closing tag. To JavaScript that line is a comment.
 *   Rewriting `<!--` or `<script` instead would change regular expressions
 *   (`<\script` matches whitespace; `\!` is an error with the `u` flag) and
 *   cannot be done in operator position without parsing the code.
 */
export function inlineScript(code: string): string {
  const body = code.replace(
    /<\/(script)/gi,
    (_match, name: string) => `<\\/${name}`,
  );
  return body.includes('<!--') ? `${body}\n//-->` : body;
}

/**
 * `value` as JSON that reads back unchanged both as the text of a
 * `<script type="application/json">` element and as a JavaScript expression
 * inside a script: `<`, `>` and `&` become `\u` escapes, so no tag, comment
 * or character reference can form, and so do U+2028 and U+2029.
 */
export function inlineJson(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError('Value has no JSON form.');
  return json.replace(
    /[<>&\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}
