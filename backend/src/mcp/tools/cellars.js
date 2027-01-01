// Cellar read tools. PII rule: member EMAILS are never returned over MCP —
// the REST /members and /audit sub-routes are TOKEN_EXCLUSIONS for the same
// reason; here we return only counts and the caller's own role.
const { z } = require('zod');
const Bottle = require('../../models/Bottle');
const Rack = require('../../models/Rack');
const User = require('../../models/User');
const { CONSUMED_STATUSES, NOT_IN_CELLAR_STATUSES, ORDERED_STATUS } = require('../../config/constants');
const { registerTool } = require('../registry');
const { getCellarRole } = require('../../utils/cellarAccess');
const { orderCellars } = require('../../utils/cellarOrder');
const { ok, fail, MSG_CELLAR_NOT_FOUND, resolveCellarAccess, accessibleCellars, countBottlesByCellar } = require('../toolUtil');

registerTool({
  name: 'list_cellars',
  title: 'List my cellars',
  description:
    'Lists every cellar the user owns or is a member of, with their role and the number of active bottles in each, ' +
    'in the order the user sees them (the default cellar first). ' +
    'Call this first when you need a cellar_id for other tools, or when the user asks what cellars they have.',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: {},
  handler: async (_args, ctx) => {
    const [mine, me] = await Promise.all([
      accessibleCellars(ctx.user.id).sort({ createdAt: -1 }),
      User.findById(ctx.user.id).select('preferences.defaultCellarId preferences.cellarOrder').lean(),
    ]);
    const cellars = orderCellars(mine, me?.preferences);
    const ids = cellars.map((c) => c._id);
    const countByCellar = await countBottlesByCellar(ids);
    const data = cellars.map((c) => ({
      cellar_id: c._id,
      name: c.name,
      description: c.description || null,
      role: getCellarRole(c, ctx.user.id),
      active_bottles: countByCellar.get(String(c._id)) || 0,
      shared: (c.members || []).length > 0,
    }));
    return ok(`${data.length} cellar(s)`, data);
  },
});

registerTool({
  name: 'get_cellar',
  title: 'Get one cellar',
  description:
    'Returns one cellar\'s summary: name, your role, active-bottle count, consumed count, on-order count (bought, not delivered yet), rack count, member count. ' +
    'Call when the user refers to a specific cellar and you already know its cellar_id (from list_cellars).',
  scope: 'read',
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputSchema: { cellar_id: z.string().describe('Cellar id from list_cellars') },
  handler: async (args, ctx) => {
    const access = await resolveCellarAccess(ctx.user.id, args.cellar_id);
    if (!access) return fail('not_found', MSG_CELLAR_NOT_FOUND);
    const { cellar, role } = access;
    const [active, consumed, onOrder, racks] = await Promise.all([
      Bottle.countDocuments({ cellar: cellar._id, status: { $nin: NOT_IN_CELLAR_STATUSES } }),
      Bottle.countDocuments({ cellar: cellar._id, status: { $in: CONSUMED_STATUSES } }),
      Bottle.countDocuments({ cellar: cellar._id, status: ORDERED_STATUS }),
      Rack.countDocuments({ cellar: cellar._id, deletedAt: null }),
    ]);
    return ok(`Cellar "${cellar.name}"`, {
      cellar_id: cellar._id,
      name: cellar.name,
      description: cellar.description || null,
      role,
      active_bottles: active,
      consumed_bottles: consumed,
      on_order_bottles: onOrder,
      racks,
      member_count: (cellar.members || []).length,
      created_at: cellar.createdAt,
    });
  },
});
