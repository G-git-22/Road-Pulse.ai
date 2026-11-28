// Optional pull path: read the ROADPULSE output topics straight from the Condense
// Kafka cluster and wrap each record in the same envelope the Condense webhook
// service posts, so both paths feed the store identically.
import kafkajs from 'kafkajs';

const { Kafka, logLevel } = kafkajs;
const SHORT_TOPICS = ['enriched', 'driver-risks', 'risk-episodes', 'advisories', 'dlq'];

export async function startKafkaBridge(store, env) {
  if (!env.KAFKA_PASSWORD) {
    store.setKafkaState('off');
    return null;
  }
  const prefix = env.KAFKA_TOPIC_PREFIX || 'crash-tester_roadpulse-';
  const kafka = new Kafka({
    clientId: 'roadpulse-console',
    brokers: (env.KAFKA_BOOTSTRAP_SERVERS || '20.219.168.118:9093').split(','),
    ssl: false,
    sasl: {
      mechanism: (env.KAFKA_SASL_MECHANISM || 'scram-sha-512').toLowerCase(),
      username: env.KAFKA_USERNAME || 'crash-tester',
      password: env.KAFKA_PASSWORD,
    },
    connectionTimeout: 15000,
    logLevel: logLevel.WARN,
    retry: { retries: 10, initialRetryTime: 500, maxRetryTime: 10000 },
  });
  const consumer = kafka.consumer({ groupId: env.KAFKA_GROUP_ID || 'crash-tester_roadpulse-console' });
  consumer.on(consumer.events.CONNECT, () => store.setKafkaState('connected'));
  consumer.on(consumer.events.DISCONNECT, () => store.setKafkaState('disconnected'));
  consumer.on(consumer.events.CRASH, (e) => store.setKafkaState('error', String(e.payload?.error?.message || e.payload?.error || 'crashed')));

  store.setKafkaState('connecting');
  try {
    await consumer.connect();
    await consumer.subscribe({ topics: SHORT_TOPICS.map((t) => prefix + t), fromBeginning: false });
    await consumer.run({
      eachMessage: async ({ topic, partition, message }) => {
        let data;
        try {
          data = JSON.parse(message.value?.toString('utf8') || 'null');
        } catch {
          return;
        }
        store.ingest(
          {
            source: 'condense-roadpulse',
            topic,
            short_topic: topic.startsWith(prefix) ? topic.slice(prefix.length) : topic,
            partition,
            offset: Number(message.offset),
            key: message.key?.toString('utf8') ?? null,
            received_at: new Date().toISOString(),
            data,
          },
          'kafka',
        );
      },
    });
    store.setKafkaState('connected');
  } catch (err) {
    store.setKafkaState('error', String(err?.message || err));
    console.error('[kafka] bridge failed:', err?.message || err);
  }
  return consumer;
}
