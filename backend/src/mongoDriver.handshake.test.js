/**
 * The MongoDB driver can build its handshake inside Jest.
 *
 * The driver loads Node's `os` module with a dynamic import(), which Jest's
 * sandbox refuses. It does not report that: it sends empty client metadata,
 * and the server turns every connection away ("Missing required sub-document
 * 'driver'"). The transform for mongodb/lib/runtime_adapters.js in
 * package.json makes the import work here. When this test fails and the
 * application itself connects, the driver loads the module from another file.
 */
const mongoose = require('mongoose');

test('the client metadata names the driver', async () => {
  const client = new mongoose.mongo.MongoClient('mongodb://127.0.0.1:1');
  const metadata = await client.options.metadata;
  await client.close();
  expect(metadata.driver).toMatchObject({ name: expect.stringContaining('nodejs') });
});
