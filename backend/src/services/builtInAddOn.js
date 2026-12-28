/**
 * The OAuthClient row of the built-in add-on (config/builtInAddOn). Called once
 * at every start (server.js). There is no REST or MCP caller.
 */
const OAuthClient = require('../models/OAuthClient');
const { API_AUDIENCE } = require('../config/addOnRights');
const { DEJA_BU, returnAddress } = require('../config/builtInAddOn');

/**
 * Write the row, or bring it up to date: the name, the rights and the return
 * address follow the code and FRONTEND_URL. The salt of the ids it knows its
 * members by is made once and stays, or every member would be a stranger to the
 * app. It is written whatever the state of the add-ons flag, which is asked on
 * every request.
 */
const ensureBuiltInAddOn = () => OAuthClient.updateOne(
  { clientId: DEJA_BU.clientId },
  {
    // 'none': an app on a phone cannot keep a secret, so there is none.
    $set: { clientName: DEJA_BU.name, redirectUris: [returnAddress()], scopes: [...DEJA_BU.rights], tokenEndpointAuthMethod: 'none' },
    $setOnInsert: { audience: API_AUDIENCE, memberIdSalt: OAuthClient.generateMemberIdSalt() },
  },
  { upsert: true },
);

module.exports = { ensureBuiltInAddOn };
