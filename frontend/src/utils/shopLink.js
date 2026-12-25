/**
 * A shop's link as a page shows it: only an http(s) address, labelled by its site. The
 * site is what a person can judge: the link may have been written by an add-on, or by
 * somebody they share a cellar with.
 */
export default function shopLink(url) {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return null;
  try {
    return { href: url, host: new URL(url).hostname.replace(/^www\./, '') };
  } catch {
    return null;
  }
}
