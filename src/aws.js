// Optional AWS SDK v3 adapter for DynamoDB, S3, and SNS.
// Runs in real AWS/LocalStack mode only when USE_AWS=true (or TABLE_NAME/BUCKET_NAME/TOPIC_ARN
// are configured with @aws-sdk/* installed). Otherwise falls back honestly to local in-memory simulation.

const TABLE_NAME = process.env.TABLE_NAME || "";
const BUCKET_NAME = process.env.BUCKET_NAME || "";
const TOPIC_ARN = process.env.TOPIC_ARN || "";
const ENDPOINT = process.env.AWS_ENDPOINT_URL || process.env.LOCALSTACK_ENDPOINT || undefined;
const USE_AWS = process.env.USE_AWS === "true" || Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);

let sdkPromise = null;

async function loadAwsClients() {
  if (!USE_AWS) return null;
  if (!sdkPromise) {
    sdkPromise = (async () => {
      try {
        const [ddbMod, s3Mod, snsMod] = await Promise.all([
          import("@aws-sdk/client-dynamodb"),
          import("@aws-sdk/client-s3"),
          import("@aws-sdk/client-sns"),
        ]);
        const cfg = ENDPOINT ? { endpoint: ENDPOINT, region: process.env.AWS_REGION || "ap-south-1" } : {};
        return {
          ddbMod,
          s3Mod,
          snsMod,
          ddb: new ddbMod.DynamoDBClient(cfg),
          s3: new s3Mod.S3Client(cfg),
          sns: new snsMod.SNSClient(cfg),
        };
      } catch {
        return null;
      }
    })();
  }
  return sdkPromise;
}

const memoryStore = new Map();

export async function getRuntimeStatus() {
  const sdk = await loadAwsClients();
  const realAws = Boolean(sdk && TABLE_NAME);
  return {
    mode: realAws ? (ENDPOINT ? "localstack" : "aws") : "local-simulation",
    services: {
      dynamodb: realAws && Boolean(TABLE_NAME) ? "live" : "simulated",
      s3: Boolean(sdk && BUCKET_NAME) ? "live" : "simulated",
      sns: Boolean(sdk && TOPIC_ARN) ? "live" : "simulated",
      cedar: "local-policy-check",
    },
    resources: {
      tableName: TABLE_NAME || "SecretSantaGroups (template.yaml)",
      bucketName: BUCKET_NAME || "secret-santa-wishlists-* (template.yaml)",
      topicArn: TOPIC_ARN || "SecretSantaDropoutAlerts (template.yaml)",
      endpoint: ENDPOINT || null,
    },
  };
}

export async function saveGroup(groupId, data) {
  const sdk = await loadAwsClients();
  memoryStore.set(groupId, data);

  const actions = [];
  if (sdk && TABLE_NAME) {
    const { PutItemCommand } = sdk.ddbMod;
    for (const assignment of Object.values(data.assignments)) {
      await sdk.ddb.send(
        new PutItemCommand({
          TableName: TABLE_NAME,
          Item: {
            groupId: { S: groupId },
            giverId: { S: assignment.giverId },
            receiverId: { S: assignment.receiverId },
            token: { S: assignment.token },
            exclusions: { S: JSON.stringify(data.exclusions) },
            participants: { S: JSON.stringify(data.participants) },
          },
        })
      );
    }
    actions.push({ service: "DynamoDB", mode: "live", detail: `PutItem x${Object.keys(data.assignments).length} into ${TABLE_NAME}` });
  } else {
    actions.push({ service: "DynamoDB", mode: "simulated", detail: `Stored ${Object.keys(data.assignments).length} items in memory (install @aws-sdk/* & set USE_AWS=true for live DynamoDB)` });
  }

  if (sdk && BUCKET_NAME) {
    const { PutObjectCommand } = sdk.s3Mod;
    await sdk.s3.send(
      new PutObjectCommand({
        Bucket: BUCKET_NAME,
        Key: `wishlists/${groupId}.json`,
        ContentType: "application/json",
        Body: JSON.stringify({ groupId, budget: data.budget || null, participants: data.participants }, null, 2),
      })
    );
    actions.push({ service: "S3", mode: "live", detail: `PutObject wishlists/${groupId}.json to ${BUCKET_NAME}` });
  } else {
    actions.push({ service: "S3", mode: "simulated", detail: `Wishlist snapshot wishlists/${groupId}.json prepared (no live S3 bucket connected)` });
  }

  return actions;
}

export async function loadGroup(groupId) {
  if (memoryStore.has(groupId)) return memoryStore.get(groupId);
  const sdk = await loadAwsClients();
  if (!sdk || !TABLE_NAME) return null;

  const { QueryCommand } = sdk.ddbMod;
  const res = await sdk.ddb.send(
    new QueryCommand({
      TableName: TABLE_NAME,
      KeyConditionExpression: "groupId = :g",
      ExpressionAttributeValues: { ":g": { S: groupId } },
    })
  );
  if (!res.Items?.length) return null;

  const assignments = {};
  let participants = [];
  let exclusions = [];
  for (const item of res.Items) {
    const giverId = item.giverId.S;
    assignments[giverId] = {
      giverId,
      receiverId: item.receiverId.S,
      token: item.token.S,
    };
    if (item.participants?.S && !participants.length) participants = JSON.parse(item.participants.S);
    if (item.exclusions?.S && !exclusions.length) exclusions = JSON.parse(item.exclusions.S);
  }
  const group = { participants, exclusions, assignments };
  memoryStore.set(groupId, group);
  return group;
}

export async function persistRepair(groupId, group, droppedId, notifiedGivers, strategy) {
  const sdk = await loadAwsClients();
  memoryStore.set(groupId, group);

  const actions = [];
  if (sdk && TABLE_NAME) {
    const { DeleteItemCommand, PutItemCommand } = sdk.ddbMod;
    await sdk.ddb.send(
      new DeleteItemCommand({
        TableName: TABLE_NAME,
        Key: { groupId: { S: groupId }, giverId: { S: droppedId } },
      })
    );
    for (const giverId of notifiedGivers) {
      const a = group.assignments[giverId];
      await sdk.ddb.send(
        new PutItemCommand({
          TableName: TABLE_NAME,
          Item: {
            groupId: { S: groupId },
            giverId: { S: giverId },
            receiverId: { S: a.receiverId },
            token: { S: a.token },
            exclusions: { S: JSON.stringify(group.exclusions) },
            participants: { S: JSON.stringify(group.participants) },
          },
        })
      );
    }
    actions.push({ service: "DynamoDB", mode: "live", detail: `Deleted ${droppedId} & updated ${notifiedGivers.join(", ")} in ${TABLE_NAME}` });
  } else {
    actions.push({ service: "DynamoDB", mode: "simulated", detail: `Removed ${droppedId} & updated ${notifiedGivers.join(", ")} in memory (${strategy})` });
  }

  if (sdk && TOPIC_ARN) {
    const { PublishCommand } = sdk.snsMod;
    await sdk.sns.send(
      new PublishCommand({
        TopicArn: TOPIC_ARN,
        Subject: "Secret Santa match updated",
        Message: JSON.stringify({ groupId, notifiedGivers, strategy }),
      })
    );
    actions.push({ service: "SNS", mode: "live", detail: `Published alert to ${TOPIC_ARN} for ${notifiedGivers.join(" & ")}` });
  } else {
    actions.push({ service: "SNS", mode: "simulated", detail: `Alert queued ONLY for ${notifiedGivers.join(" & ")} (no live SNS topic connected)` });
  }

  return actions;
}
