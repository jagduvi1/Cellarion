// The add-on rules: what a member agrees to when they register an add-on
// (BuildAddOnSection). A legal text, so English only and not translated, like
// pages/RegistryTerms.js. `version` is the server's, stored with the acceptance:
// a change to what these rules say needs a new CURRENT_ADDON_RULES_VERSION in
// backend config/legal.js. Several rules are also enforced by the server
// (config/addOnRights, utils/addOnName).
export default function AddOnRules({ version }) {
  return (
    <div lang="en">
      <h3>Add-on rules</h3>
      {version && <p className="settings-hint">Version {version}</p>}
      <ol className="settings-hint">
        <li><strong>One purpose.</strong> Your add-on does something extra, or does one thing Cellarion has and does it better.</li>
        <li><strong>The cellar stays in Cellarion.</strong> What a member adds through your add-on is saved in Cellarion.</li>
        <li><strong>No moving members.</strong> Your add-on does not import the cellar into another cellar service, and does not ask members to switch.</li>
        <li><strong>Only a working copy.</strong> Your add-on keeps the data it needs for as long as it needs it, and deletes it when the member removes the add-on.</li>
        <li><strong>The data is your responsibility.</strong> You are responsible for the data your add-on receives. Your privacy policy says what you do with it.</li>
        <li><strong>Not made by Cellarion.</strong> Your add-on says so clearly, and its name does not contain &ldquo;Cellarion&rdquo;.</li>
        <li><strong>Members see who you are.</strong> They see your add-on&rsquo;s name, what it adds, who runs it, what it costs, its website and its privacy policy. The contact address is only for Cellarion.</li>
        <li><strong>Payment is between you and your users.</strong> Cellarion takes no fee and handles no refunds.</li>
        <li><strong>Breaking the rules.</strong> Cellarion may switch off an add-on that breaks these rules.</li>
      </ol>
    </div>
  );
}
