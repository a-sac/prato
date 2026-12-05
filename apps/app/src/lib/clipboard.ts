/** Copies text; `false` when the clipboard is missing (insecure context) or rejects. */
export async function writeClipboard(text: string): Promise<boolean> {
  try {
    // `clipboard` is missing outside a secure context.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- see above
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
