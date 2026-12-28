/**
 * Error codes with one fixed meaning: code → the English `error` sent with it.
 *
 * A route answers `res.status(n).json(errorBody('invalid_credentials'))`, which
 * is `{ error: 'Invalid credentials', code: 'invalid_credentials' }`. The
 * English `error` stays for API clients; the app shows the translation
 * `errors.codes.<code>` when one exists (frontend utils/friendlyError.js) and
 * this English otherwise.
 *
 * A code listed here means the same thing wherever it is sent, which is what
 * makes it translatable: never reword one into another meaning or reuse it for
 * a different refusal — add a new code instead. `{{name}}` in a sentence is
 * filled from the same-named field, and that field is sent in the body too, so
 * the translation can use it. A count goes in `count`, so a translation can
 * have plural forms.
 *
 * Codes: snake_case starting with a letter (two older ones are upper case),
 * never ending in _one/_other/_zero/_two/_few/_many — Weblate reads a key
 * ending like that as a plural family. errorCodes.test.js holds these rules,
 * and the frontend's locales/errorCodes.test.js only accepts a translation
 * whose code is listed here.
 *
 * Other codes the server sends (`state_changed`, `invalid`, …) are not listed
 * yet; they keep their English until they are moved here with one meaning.
 */
const ERROR_CODES = {
  // Signing in
  credentials_required: 'Username and password are required',
  invalid_credentials: 'Invalid credentials',
  EMAIL_NOT_VERIFIED: 'Please verify your email address before logging in.',
  // Registration
  registration_fields_required: 'Username, email, and password are required',
  username_invalid: 'Username must be 3–30 characters and use only letters, numbers, dots, underscores, or hyphens.',
  consent_required: 'You must accept the privacy policy and consent to data processing to register',
  REGISTRATION_REJECTED: 'Registration failed. Please check your details and try again.',
  password_signup_disabled: 'Password sign-up is disabled on this server.',
  // Email confirmation and password reset
  verification_token_invalid: 'Invalid or expired verification token',
  reset_token_invalid: 'Invalid or expired reset token',
  // The public demo
  demo_disabled: 'The demo is switched off on this server.',
  // Wishlist
  wishlist_shop_url_invalid: 'The shop link must be a web address (http:// or https://)',
  // Offering wines made on a self-hosted install to the shared registry
  bridge_not_connected: 'This install is not connected to the shared registry.',
  contribution_wine_ids_invalid: 'Choose between 1 and {{max}} wines to offer.',
  contribution_already_sent: 'This wine is already with the shared registry; it is answered there.',
  contribution_not_offered: 'This wine has not been offered to the shared registry.',
  // Blog posts in more than one language (admin)
  blog_language_invalid: 'Choose the language the post is written in.',
  blog_translation_of_invalid: 'Choose the original post this one translates.',
  blog_translation_of_translation: 'A translation must point at the original post, not at another translation.',
  blog_translation_same_language: 'A translation must be in another language than its original.',
  blog_translation_exists: 'The original already has a translation in this language.',
  blog_original_has_translations: 'This post has translations of its own, so it cannot be a translation.',
  blog_language_taken_by_translation: 'A translation of this post is already in that language.',
  // Confirming an action with the account password
  password_confirmation_required: 'Password confirmation is required',
  password_incorrect: 'Password is incorrect',
  // Add-ons: registering one and changing it (/api/add-ons; services/addOnOps.js)
  addon_not_found: 'Add-on not found',
  addon_limit: 'An account can have {{max}} add-ons. Remove one to add another.',
  addon_rules_required: 'Accept the add-on rules first.',
  addon_name_invalid: 'Give the add-on a name of {{min}} to {{max}} characters.',
  addon_name_reserved: 'The name of the add-on, and of who runs it, cannot contain "Cellarion" or "Déjà Bu".',
  addon_name_characters: 'The name of the add-on, or of who runs it, has an emoji or a hidden character, or mixes two alphabets. Use the letters of one alphabet.',
  addon_name_taken: 'Another add-on already has this name, or one that looks the same.',
  addon_field_invalid: 'A field is empty, too short, too long, or has a hidden character (some emoji have one): {{field}}',
  addon_https_required: 'The website and the privacy policy must be addresses that start with https://',
  addon_email_invalid: 'Enter a valid contact email address.',
  addon_return_addresses_invalid: 'Give 1 to {{max}} return addresses that start with https:// (http:// only for localhost), without # or a user name.',
  addon_runs_on_invalid: 'runsOn must be server or device.',
  addon_rights_invalid: 'An add-on cannot ask for this right: {{right}}',
  addon_no_secret: 'This add-on has no secret.',
  addon_incomplete: 'This add-on was not removed completely. Remove it again.',
  addon_owner_stopped: 'Cellarion has stopped one of your add-ons. Until that is settled you cannot add another one, or remove the stopped one. Write to us on the support page.',
  // Add-ons: connecting one and removing it again (/api/add-ons/consent, /api/add-ons/connected, /api/mcp/oauth/approve; services/addOnConnections.js)
  addon_link_invalid: 'This link is not complete, or the add-on is not there any more. Go back to the add-on and connect again.',
  addon_full: 'This add-on can have {{max}} members until Cellarion has checked it, and it has that many now.',
  addon_connections_full: 'You have connected {{max}} add-ons, which is the most an account can have. Remove one in Settings first.',
  addon_changed: 'This add-on changed while the page was open, so your answer was not saved. Read it again, and then choose again.',
  addon_not_connected: 'This add-on is not connected to your account.',
  // Add-ons: stopping one (middleware/apiTokenAuth.js, services/addOnConnections.js, /api/admin/add-ons; services/addOnAdmin.js)
  addon_stopped: 'Cellarion has stopped this add-on, so it does not work now.',
  addon_not_stopped: 'This add-on is not stopped.',
  addon_stop_reason: 'Give a reason of {{min}} to {{max}} characters. The builder and the members read it.',
  // Add-ons: the page of one, and the check (/api/add-ons/:id/page, /pictures, /check, /api/admin/add-ons; services/addOnPage.js, services/addOnCheck.js)
  addon_picture_invalid: 'Choose a JPEG, PNG or WebP picture of at most {{max}} MB.',
  addon_pictures_full: 'A page can have {{max}} pictures. Remove one to add another.',
  addon_page_incomplete: 'Fill in the page first. Something is missing or too short.',
  addon_check_waiting: 'You have asked for the check already. You get an answer here.',
  addon_check_not_asked: 'Nobody waits for this check any more. Load the page again.',
  addon_not_checked: 'This add-on has no mark.',
  addon_check_reason: 'Give a reason of {{min}} to {{max}} characters. The builder reads it.',
  // Add-ons: the calls an add-on makes with its own key (middleware/apiTokenAuth.js, middleware/addOnKey.js, services/apiBottleAdd.js, services/addOnUsage.js, services/apiWineTell.js)
  addon_key_required: "This call is for an add-on: send the add-on's own key.",
  addon_rights_required: 'This add-on gets everything on its list that is not optional, or nothing. Allow all of it, or cancel.',
  addon_right_missing: 'The member has not allowed this: {{right}}',
  addon_field_refused: 'An add-on cannot send this field: {{field}}',
  addon_name_while_stopped: 'While Cellarion has stopped one of your add-ons, you cannot change the name of any of them.',
  addon_other_owner: 'Moving this bottle would give it to somebody else. Only you can do that, in Cellarion.',
  addon_slot_taken: 'Another bottle is in this place.',
  addon_bottle_gone: 'This bottle is not in the cellar any more, or has not arrived yet.',
  addon_busy: 'This add-on is asking for too much right now. Try again in a few minutes.',
  addon_daily_limit: 'This add-on has used up its {{limit}} calls of this kind for today.',
  label_photo_invalid: 'The photo of the label must be a JPEG, PNG or WebP image.',
  told_wines_waiting: 'Cellarion has {{limit}} wines from you to look at already. You can tell it about more when some of them are done.',
  // Cellar lights: light controllers
  lights_controller_name_invalid: 'A light controller needs a name of at most {{max}} characters.',
  lights_controller_limit: 'You can have at most {{max}} light controllers. Remove one first.',
  lights_cellar_not_found: 'That cellar was not found, or you may not edit it.',
  lights_controller_not_found: 'Light controller not found',
  lights_controller_not_connected: 'The light controller is not connected right now.',
  // Cellar lights: the device routes (/api/lights/stream, /frame, /status)
  lights_device_token_required: 'This route is for a light controller: send its own token.',
  lights_status_invalid: 'The status report does not fit the protocol.',
  lights_streams_full: 'The server cannot take another live connection right now. Try again in a minute.',
  // Cellars
  cellar_not_found: 'Cellar not found',
  // Bottles
  bottle_not_found: 'Bottle not found',
  // Wines
  wine_not_found: 'Wine not found',
  wine_list_size: 'Send a list of 1 to {{max}} wines.',
  // Wine lists (/api/wine-lists; middleware/wineListAccess.js)
  wine_list_not_found: 'Wine list not found',
  wine_list_read_only: 'Only the owner and the editors of a cellar can change its wine lists.',
  wine_list_changed: 'This wine list has changed since it was loaded, so nothing was saved. Load it again, then make the change once more.',
  wine_list_private_wine: "A wine that is still another member's private draft cannot be put on a wine list.",
  // Importing a reviewed file (POST /api/bottles/import/confirm, sent again with the same import key)
  import_already_started: 'This import was already sent and may still be running. Check the cellar before you import the file again.',
  import_already_done: 'This import was already added to the cellar.',
  // Photos
  image_not_found: 'Image not found',
  photo_not_ready: 'This photo is not ready yet — try again once it has been processed.',
  photo_changed: 'The photo changed meanwhile — reload it and try again.',
  // A photo's label close-up (PUT /api/images/:id/label, MCP set_photo_label)
  label_crop_daily_limit: 'You have changed {{max}} label close-ups in the last 24 hours, which is the most one member can change in a day. Try again tomorrow.',
  label_crop_body_invalid: 'Send box ({ x, y, w, h }, or null for the whole photo) or auto: true — exactly one.',
  label_crop_box_invalid: 'box must be { x, y, w, h }: fractions of the photo, each side at least 0.05.',
  label_crop_failed: 'The label close-up could not be cut from this photo. Try again, or report the photo.',
  // Which face a photo shows (PUT /api/images/:id/side, MCP set_photo_side)
  photo_side_invalid: "side must be 'front' or 'back'.",
  photo_side_not_yours: 'Only the person who took this photo can mark it as the front or the back label.',
  // Racks
  rack_not_found: 'Rack not found',
  // Changing the shelves of a wine cabinet that holds bottles (PUT /api/racks/:id)
  cabinet_edit_bottles_without_place: 'This change would leave {{count}} bottle(s) without a place, on shelf {{shelves}} (counted from the top, as the cabinet is now). Move them first, then change the shelves.',
  // Taking rows out of a grid, an open shelf, a honeycomb or a stack
  rack_rows_hold_bottles: 'There are {{count}} bottle(s) in the rows you want to remove. Move them first, then remove the rows.',
  rack_renumbered_since_read: 'The slots of this rack got new numbers after you read it, so this request changed nothing. Read the rack again before you change it: it may already hold a change you sent earlier.',
  // Cellar lights: a rack's light map and its set-up (/api/racks/:id/light-map)
  lights_rack_not_supported: 'Lights cannot be set up for this kind of rack yet. They work with grid racks and with shelves that hold one bottle in each place.',
  lights_map_edit_denied: 'Only an owner or an editor of the cellar can set up its lights.',
  lights_controller_not_here: "That light controller is not placed in this rack's cellar.",
  lights_map_not_yours: 'Another member set up the lights of this rack with their own light controller. Only they can change them.',
  lights_map_not_found: 'This rack has no light map.',
  lights_map_invalid: 'The light map is not complete, or it does not fit the rack.',
  lights_map_past_strip: 'Row {{row}} goes past the end of the strip, which has {{count}} LEDs.',
  lights_map_row_too_short: 'Row {{row}} needs at least one LED for each place between its first and its last LED.',
  lights_map_leds_too_wide: 'The places of row {{row}} are too close together for {{count}} LEDs each. Choose fewer LEDs for each bottle.',
  lights_map_rows_overlap: 'Rows {{row}} and {{otherRow}} use the same LEDs.',
  lights_map_overlaps_rack: 'Row {{row}} uses LEDs that the lights of {{rack}} already use on the same strip.',
  lights_suggest_needs_rows: 'Mark the first and the last LED of rows 1 and 2 first.',
  lights_probe_led_invalid: 'Choose an LED from 0 to {{max}}.',
  lights_probe_place_not_mapped: 'Place {{place}} is not in a row whose LEDs are marked yet.',
  // Cellar lights: what a cellar's lights show (/api/cellars/:id/lights/scene)
  lights_scene_invalid: 'The lights cannot show that. Check what was asked for and try again.',
  // Tastings (/api/tastings, /api/tasting-guest; services/tastingShared.js)
  tasting_not_found: 'Tasting not found',
  tasting_host_only: 'Only the host of the tasting can do that.',
  tasting_closed: 'This tasting is closed.',
  tasting_not_planned: 'That can only be changed before the tasting starts.',
  tasting_not_running: 'The tasting is not running.',
  tasting_wine_revealed: 'This wine has been revealed, so that can no longer change.',
  tasting_wine_scored: 'Somebody has already entered something for this wine, so it stays in the flight.',
  tasting_wine_locked: 'A wine cannot be taken out of this tasting once the letters are dealt.',
  tasting_no_wines: 'Add at least one wine before you start.',
  tasting_helper_needed: 'Choose a helper first: in a double-blind tasting someone other than the host holds the key.',
  tasting_currency_needed: 'Say which currency the prices are in before you start: the price is one of the things guessed.',
  tasting_full: 'This tasting is full.',
  tasting_wines_full: 'A tasting holds at most {{max}} wines.',
  tasting_my_wines_full: 'You can bring at most {{max}} wines.',
  tasting_bottles_brought: 'Others have put their bottles in already. Take those out before you change this.',
  tasting_flight_revealed: 'That flight has been revealed, so no wine can join it any more.',
  tasting_too_many_open: 'You have {{max}} tastings that are not closed yet. Close or delete one first.',
  tasting_too_many_hosted: 'You host {{max}} tastings, the most there can be. Delete one you no longer need first.',
  tasting_join_closed: 'This link no longer lets people join.',
  tasting_guest_name_needed: 'Enter the name the others will see.',
  tasting_already_in: 'You are already in this tasting.',
  tasting_not_joined: 'Accept the invitation first.',
  tasting_invites_spent: 'You have sent {{max}} invitations in the last day. Try again tomorrow, or share the join link.',
  tasting_declined_stays: 'This member said no to the invitation and stays on the list, so they are not asked a second time. They can still join by the link.',
  tasting_no_such_glass: 'This tasting has no wine {{letter}}.',
  tasting_score_invalid: 'That score does not fit the {{scale}}-point scale.',
  tasting_not_your_bottle: 'That is not a bottle of yours to mark, or its wine is not revealed yet.',
  tasting_bottle_gone: 'That bottle is no longer in a cellar you can change.',
  tasting_changed: 'The tasting changed while you were working. Look again, then try once more.',
  tasting_not_closed: 'Close the tasting first: a write-up is made from its final results.',
  tasting_writeup_taken_down: 'A moderator took this page down. Change your text before you publish it again.',
  // The moderators' queue (/api/discussions/moderation/reports)
  report_changed: 'This report has new words. Look again, then decide.',
  // Tasting groups (/api/tasting-groups; services/tastingShared.js)
  tasting_group_not_found: 'This group is not here any more, or you are no longer in it.',
  tasting_group_owner_only: 'Only the organiser of the group can do that.',
  tasting_group_full: 'A group holds at most {{max}} members.',
  tasting_too_many_groups: 'You organise {{max}} groups. Delete one first.',
  tasting_group_organiser_full: 'This member organises {{max}} groups already, the most there can be. Choose somebody else.',
  tasting_group_sends: 'This group has been invited to {{max}} tastings today. Try again tomorrow.',
  tasting_group_invites_spent: 'You have sent {{max}} invitations in the last day. Try again tomorrow.',
  tasting_group_changed: 'The group changed while you were working. Look again, then try once more.',
};

/** The JSON body of a coded error, with `fields` filled into the sentence and sent along. */
function errorBody(code, fields = {}) {
  const sentence = ERROR_CODES[code];
  if (sentence === undefined) throw new Error(`Unknown error code "${code}" — add it to config/errorCodes.js`);
  const error = sentence.replace(/\{\{(\w+)\}\}/g, (match, name) => (name in fields ? String(fields[name]) : match));
  return { error, code, ...fields };
}

module.exports = { ERROR_CODES, errorBody };
