/** Bytes as text for a host call, which carries JSON only. */

type Base64Bytes = { fromBase64?(text: string): Uint8Array<ArrayBuffer> };
type Base64Text = { toBase64?(): string };

/** Throws for text that is no base64. */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  // Not in every browser yet.
  const native = Uint8Array as unknown as Base64Bytes;
  return native.fromBase64
    ? native.fromBase64(text)
    : Uint8Array.from(atob(text), (sign) => sign.charCodeAt(0));
}

export function toBase64(bytes: Uint8Array): string {
  const native = bytes as unknown as Base64Text;
  if (native.toBase64) return native.toBase64();
  let text = '';
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}
