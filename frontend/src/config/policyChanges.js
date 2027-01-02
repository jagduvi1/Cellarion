/**
 * What changed in the Privacy Policy, version by version, in a sentence or two
 * each: for the box that asks a member to accept a new version
 * (components/ReconsentModal) and for the top of the policy (pages/PrivacyPolicy).
 * The policy itself is what counts.
 *
 * Newest first. The first `version` is the one in backend config/legal.js and on
 * the page: policyChanges.test.js holds the three together, so a new version of
 * the policy cannot go out without a word on what it changes.
 */
export const policyChanges = (t) => [
  { version: '2027-01-02', items: [t('policyChanges.forumPlace', 'In the forum we also keep how far you have read in each thread, so that it opens where you stopped.')] },
  {
    version: '2026-12-28',
    items: [
      t('policyChanges.addOnsAtOnce', 'Add-ons: before you connect one, you see everything it asks for. You now allow all of it together or do not connect it. Only what is marked as optional can be left out.'),
      t('policyChanges.whereBought', 'If you let an add-on see what you paid for a bottle, it also sees when and where you bought it. The policy did not say so before.'),
    ],
  },
  {
    version: '2026-12-27',
    items: [
      t('policyChanges.addOns', 'A new part about add-ons: apps by others that you can connect to your account, what they can see and do, and who is responsible for the data they get.'),
      t('policyChanges.wineCount', 'For 14 days we keep which wines of the shared registry were shown to you, to find somebody who copies it.'),
    ],
  },
  {
    version: '2026-12-25',
    items: [
      t('policyChanges.tastings', 'A new part about tastings: what the host, the group and guests see and what we keep.'),
      t('policyChanges.wineLists', 'What a published wine list shows.'),
    ],
  },
  { version: '2026-12-22', items: [t('policyChanges.curatorQuestion', 'What we keep when a curator asks you about a wine you own.')] },
  { version: '2026-12-07.2', items: [t('policyChanges.controller', 'Who is responsible for your data, by name.')] },
  { version: '2026-12-07', items: [t('policyChanges.scaleway', 'Our emails are sent by Scaleway in France instead of Mailgun.')] },
  { version: '2026-11-18', items: [t('policyChanges.barcodes', 'A barcode you scan is also kept on the wine in the shared registry, without any link to you.')] },
];

/**
 * What is new for somebody who accepted `accepted`: { items, hasOlder }. `hasOlder`
 * says that they accepted a version from before this list, so more has changed than it tells.
 */
export function changesSince(t, accepted) {
  const all = policyChanges(t);
  const index = all.findIndex(({ version }) => version === accepted);
  return { items: (index === -1 ? all : all.slice(0, index)).flatMap(({ items }) => items), hasOlder: index === -1 };
}
