import JsBarcode from "jsbarcode";

const cache = new Map<string, string>();

/** Code 128 AUTO includes the standard start, checksum and stop symbols. */
export function barcodeBits(value: string): string {
  if (!value || !/^[\x20-\x7e]+$/.test(value)) return "";
  const cached = cache.get(value);
  if (cached) return cached;
  const target: { encodings?: { data: string }[] } = {};
  JsBarcode(target, value, { format: "CODE128", displayValue: false, margin: 0 });
  const bits = target.encodings?.map((e) => e.data).join("") ?? "";
  cache.set(value, bits);
  return bits;
}
