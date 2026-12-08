/**
 * The roles that curate the shared registry. One list: the wine visibility
 * rules (services/wineVisibility), the role gate of the MCP curation tools
 * (mcp/toolUtil SOMM_ROLES) and the suggestion budget
 * (services/contributionGate) all read it from here.
 *
 * Frozen: every holder has this very array, so a write through any of them
 * would widen all.
 */
const CURATION_ROLES = Object.freeze(['somm', 'admin']);

/** somm/admin — the roles whose job is completing pending rows. */
const isCurator = (roles) => Array.isArray(roles) && roles.some((r) => CURATION_ROLES.includes(r));

module.exports = { CURATION_ROLES, isCurator };
