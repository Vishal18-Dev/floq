// Bills as PDF files. The phone fetches the bill page the backend renders and
// prints it to a PDF, then hands the file to WhatsApp (share sheet) or the
// mail app (attachment, recipient filled in).
//
// expo-print, expo-sharing and expo-mail-composer are native modules that ship
// in the APK from versionCode 9. Phones still on an older APK get this JS by
// OTA without them, so the modules are loaded lazily: if they are missing,
// pdfSupported() is false and the bill goes out as a link, as before.

type Mods = {
  Print: typeof import('expo-print');
  Sharing: typeof import('expo-sharing');
  Mail: typeof import('expo-mail-composer');
  FS: typeof import('expo-file-system/legacy');
};

let mods: Mods | null | undefined;
function load(): Mods | null {
  if (mods !== undefined) return mods;
  try {
    mods = {
      Print: require('expo-print'),
      Sharing: require('expo-sharing'),
      Mail: require('expo-mail-composer'),
      FS: require('expo-file-system/legacy'),
    };
  } catch {
    mods = null;
  }
  return mods;
}

export const pdfSupported = (): boolean => load() != null;

/** Print the page at `url` to "<label>.pdf" in the cache and return its uri. */
export async function makeBillPdf(url: string, label: string): Promise<string> {
  const m = load();
  if (!m) throw new Error('PDF needs the latest floq app.');
  const res = await fetch(url);
  if (!res.ok) throw new Error('Could not load the bill. Check your internet and try again.');
  const html = await res.text();
  const { uri } = await m.Print.printToFileAsync({ html });
  const to = `${m.FS.cacheDirectory}${label.replace(/[^\w-]+/g, '-')}.pdf`;
  await m.FS.deleteAsync(to, { idempotent: true });
  await m.FS.moveAsync({ from: uri, to });
  return to;
}

/** Share sheet with the PDF; the shop picks WhatsApp and the customer's chat. */
export async function sharePdf(file: string, title: string): Promise<void> {
  const m = load()!;
  await m.Sharing.shareAsync(file, { mimeType: 'application/pdf', dialogTitle: title, UTI: 'com.adobe.pdf' });
}

/** Mail app with the PDF attached. Falls back to the share sheet with no mail app. */
export async function emailPdf(file: string, to: string, subject: string, body: string): Promise<void> {
  const m = load()!;
  if (await m.Mail.isAvailableAsync()) {
    await m.Mail.composeAsync({ recipients: to ? [to] : [], subject, body, attachments: [file] });
  } else {
    await sharePdf(file, subject);
  }
}
