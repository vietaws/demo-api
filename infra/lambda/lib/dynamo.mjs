// DynamoDB DocumentClient adapter implementing the `db` interface used by crud.mjs:
//
//   get(id)                   -> item | null
//   put(item)                 -> void                 unconditional write
//   create(item)              -> void                 conditional: fails if the ID exists
//   update(id, item)          -> void                 conditional: HttpError(404) if absent
//   delete(id)                -> void                 conditional: HttpError(404) if absent
//   scan({ limit, startKey }) -> { items, lastKey }   one page; lastKey null when done
//   count()                   -> number               follows every scan page
//
// The AWS SDK is loaded with dynamic import() on the first DynamoDB call only, so this
// module imports under `node --test` without the SDK installed (Requirement 25.3). The
// nodejs24.x Lambda runtime bundles AWS SDK for JavaScript v3.
//
// create() rethrows ConditionalCheckFailedException unchanged: the adapter cannot mint
// IDs, so crud.mjs owns the "retry with a fresh ID" loop.
import { HttpError } from './http.mjs';

const CONDITIONAL_FAILED = 'ConditionalCheckFailedException';

async function defaultSdkLoader() {
  const client = await import('@aws-sdk/client-dynamodb');
  const lib = await import('@aws-sdk/lib-dynamodb');
  return { ...client, ...lib };
}

let sdkLoader = defaultSdkLoader;
let shared; // Promise<{ doc, sdk }> for the default loader, created on first use

/**
 * Test hook: replace the SDK loader (a function resolving to an object with
 * DynamoDBClient, DynamoDBDocumentClient and the Get/Put/Delete/Scan commands).
 * Passing nothing restores the real SDK. Resets the cached DocumentClient.
 */
export function _setSdkLoader(loader) {
  sdkLoader = loader || defaultSdkLoader;
  shared = undefined;
}

function buildClient(loader) {
  return Promise.resolve()
    .then(loader)
    .then((sdk) => {
      const doc = sdk.DynamoDBDocumentClient.from(new sdk.DynamoDBClient({}), {
        marshallOptions: { removeUndefinedValues: true },
      });
      return { doc, sdk };
    });
}

function getShared() {
  if (!shared) {
    shared = buildClient(sdkLoader);
    // Do not cache a failed load; the next call tries again.
    shared.catch(() => { shared = undefined; });
  }
  return shared;
}

const isConditionalFailure = (err) => err?.name === CONDITIONAL_FAILED;

/**
 * @param {string} tableName  DynamoDB table name
 * @param {string} idField    partition key attribute, e.g. 'employee_id'
 * @param {object} [options]
 * @param {Function} [options.loadSdk]  per-instance SDK loader (tests); bypasses the shared cache
 */
export function dynamoDb(tableName, idField, { loadSdk } = {}) {
  if (typeof tableName !== 'string' || tableName === '') {
    throw new TypeError('dynamoDb requires a tableName');
  }
  if (typeof idField !== 'string' || idField === '') {
    throw new TypeError('dynamoDb requires an idField');
  }

  let own; // per-instance cache when loadSdk is given
  const client = () => {
    if (!loadSdk) return getShared();
    if (!own) {
      own = buildClient(loadSdk);
      own.catch(() => { own = undefined; });
    }
    return own;
  };

  const send = async (commandName, input) => {
    const { doc, sdk } = await client();
    return doc.send(new sdk[commandName](input));
  };

  const notFound = () => new HttpError(404, 'Item not found');
  const existsCond = {
    ConditionExpression: 'attribute_exists(#id)',
    ExpressionAttributeNames: { '#id': idField },
  };

  return {
    idField,

    async get(id) {
      const out = await send('GetCommand', { TableName: tableName, Key: { [idField]: id } });
      return out?.Item ?? null;
    },

    async put(item) {
      await send('PutCommand', { TableName: tableName, Item: item });
    },

    async create(item) {
      // A ConditionalCheckFailedException propagates as-is; crud.mjs retries with a fresh ID.
      await send('PutCommand', {
        TableName: tableName,
        Item: item,
        ConditionExpression: 'attribute_not_exists(#id)',
        ExpressionAttributeNames: { '#id': idField },
      });
    },

    async update(id, item) {
      try {
        await send('PutCommand', {
          TableName: tableName,
          Item: { ...item, [idField]: id },
          ...existsCond,
        });
      } catch (err) {
        if (isConditionalFailure(err)) throw notFound();
        throw err;
      }
    },

    async delete(id) {
      try {
        await send('DeleteCommand', {
          TableName: tableName,
          Key: { [idField]: id },
          ...existsCond,
        });
      } catch (err) {
        if (isConditionalFailure(err)) throw notFound();
        throw err;
      }
    },

    async scan({ limit, startKey } = {}) {
      const input = { TableName: tableName };
      if (Number.isInteger(limit) && limit > 0) input.Limit = limit;
      if (startKey) input.ExclusiveStartKey = startKey;
      const out = await send('ScanCommand', input);
      return { items: out?.Items ?? [], lastKey: out?.LastEvaluatedKey ?? null };
    },

    async count() {
      let total = 0;
      let startKey;
      do {
        const input = { TableName: tableName, Select: 'COUNT' };
        if (startKey) input.ExclusiveStartKey = startKey;
        const out = await send('ScanCommand', input);
        total += out?.Count ?? 0;
        startKey = out?.LastEvaluatedKey;
      } while (startKey);
      return total;
    },
  };
}
