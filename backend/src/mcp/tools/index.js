// Single place that loads every tool module (each registers its tools as a
// side-effect at require time). server.js requires this once so the registry is
// fully populated before the first request. Add new tool files here.
//
// Tool modules may require Mongoose models freely, but must NEVER top-require
// services/search or anything else that pulls the ESM-only meilisearch package
// — lazy-require those inside handlers (jest cannot parse the ESM dist, so
// every suite that loads this chain would fail).
require('./meta');
require('./cellars');
require('./bottles');
require('./racks');
require('./stats');
require('./yearInReview');
require('./analytics');
require('./wines');
require('./wineFit');
require('./personal');
require('./personalData');
require('./corrections');
require('./registryData');
require('./consume');
require('./openBottle');
require('./write');
require('./bottleEdit');
require('./bulk');
require('./wineDrafts');
require('./somm');
require('./sommImages');
require('./rack');
require('./similar');
require('./insights');
require('./drinking');
require('./journey');
require('./semantic');
require('./tasting');
require('./arrange');
require('./notify');
require('./ownerQuestions');
require('./publicContent');
require('./classifications');
require('./sweetnessTerms');
require('./taxonomy');
require('./images');
require('./account');
require('./pickLists');
require('./tastings');
require('./tastingGroups');
require('./tastingWriteup');
require('./lights');
require('./export');
require('./wineLists');
require('./adminRegistry');

module.exports = {};
