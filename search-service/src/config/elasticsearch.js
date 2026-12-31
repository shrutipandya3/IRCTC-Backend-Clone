import { Client } from '@elastic/elasticsearch';
import { config } from './config.js';
import logger from './logger.js';
import { AppError } from '../utils/error.js';

const client = new Client({
    node: config.elasticsearch.url,
});

const STATION_INDEX = config.elasticsearch.stationIndex;
const TRAIN_INDEX = config.elasticsearch.trainIndex;

/* ------------------------------------------------------------------ */
/* Shared analysis settings (used by both indices)                     */
/* ------------------------------------------------------------------ */
const analysis = {
    filter: {
        // "delhi" -> d, de, del, delh, delhi
        autocomplete_filter: {
            type: 'edge_ngram',
            min_gram: 1,
            max_gram: 20,
        },
    },
    analyzer: {
        // Used when SAVING data: split on space -> lowercase -> make prefixes
        autocomplete_analyzer: {
            type: 'custom',
            tokenizer: 'whitespace',
            filter: ['lowercase', 'autocomplete_filter'],
        },
        // Used when SEARCHING: split on space -> lowercase (NO prefixes)
        search_analyzer: {
            type: 'custom',
            tokenizer: 'whitespace',
            filter: ['lowercase'],
        },
    },
};

const indexSettings = {
    number_of_shards: config.elasticsearch.numberOfShards,
    number_of_replicas: config.elasticsearch.numberOfReplicas, // single-node docker; increase in production
    analysis,
};

// Reusable field definition: autocomplete text + exact keyword
const autocompleteTextField = {
    type: 'text',
    analyzer: 'autocomplete_analyzer',
    search_analyzer: 'search_analyzer',
    fields: {
        keyword: { type: 'keyword' }, // exact match / sorting
    },
};

/* ------------------------------------------------------------------ */
/* Index mappings                                                      */
/* ------------------------------------------------------------------ */
const stationMappings = {
    dynamic: 'strict', // reject fields we did not define
    properties: {
        id: { type: 'keyword' },
        name: autocompleteTextField,
        code: autocompleteTextField,
        city: autocompleteTextField,
        state: { type: 'keyword' },
        createdAt: { type: 'date' },
        updatedAt: { type: 'date' },
    },
};

const trainMappings = {
    dynamic: 'strict',
    properties: {
        id: { type: 'keyword' },
        trainNumber: autocompleteTextField,
        trainName: autocompleteTextField,
        coachName: { type: 'keyword' },
        totalSeats: { type: 'integer' },
        createdAt: { type: 'date' },
        updatedAt: { type: 'date' },

        // Route (one per train) with its ordered stations
        route: {
            properties: {
                id: { type: 'keyword' },
                stations: {
                    type: 'nested',
                    properties: {
                        stationId: { type: 'keyword' },
                        stationName: autocompleteTextField,
                        stationCode: { type: 'keyword' },
                        city: { type: 'keyword' },
                        sequenceNumber: { type: 'integer' },
                        arrivalTime: { type: 'keyword' }, // string like "14:30"
                        departureTime: { type: 'keyword' },
                        distanceFromOrigin: { type: 'float' },
                    },
                },
            },
        },

        // Schedules (many per train)
        schedules: {
            type: 'nested',
            properties: {
                id: { type: 'keyword' },
                departureDate: { type: 'date' },
                status: { type: 'keyword' },
            },
        },

        // Seats (many per train)
        seats: {
            type: 'nested',
            properties: {
                id: { type: 'keyword' },
                seatNumber: { type: 'integer' },
                seatType: { type: 'keyword' },
                price: { type: 'float' },
            },
        },

        // Seat count summary by seatType (plus total)
        seatSummary: {
            properties: {
                LOWER: { type: 'integer' },
                MIDDLE: { type: 'integer' },
                UPPER: { type: 'integer' },
                SIDE_LOWER: { type: 'integer' },
                SIDE_UPPER: { type: 'integer' },
                total: { type: 'integer' },
            },
        },
    },
};

/* ------------------------------------------------------------------ */
/* Shared index initializer                                            */
/* ------------------------------------------------------------------ */
const ensureIndex = async (index, mappings) => {
    try {
        const exists = await client.indices.exists({ index });
        if (exists) {
            logger.info(`Index "${index}" already exists, skipping`);
            return;
        }

        await client.indices.create({
            index,
            settings: indexSettings,
            mappings,
        });
        logger.info(`Index "${index}" created`);
    } catch (err) {
        if (err instanceof AppError) {
            throw err;
        }
        logger.error(`Failed to initialize Elasticsearch index "${index}": ${err.message}`);
        throw new AppError(
            `Elasticsearch index initialization failed for "${index}": ${err.message}`,
            503
        );
    }
};

/* ------------------------------------------------------------------ */
/* Public methods                                                      */
/* ------------------------------------------------------------------ */
const createStationIndex = async () => ensureIndex(STATION_INDEX, stationMappings);

const createTrainIndex = async () => ensureIndex(TRAIN_INDEX, trainMappings);

const initIndices = async () => {
    await createStationIndex();
    await createTrainIndex();
};

const recreateIndices = async () => {
    try {
        await client.indices.delete({
            index: [STATION_INDEX, TRAIN_INDEX],
            ignore_unavailable: true, // don't fail if one doesn't exist
        });
        logger.info('Existing indices removed');
        await initIndices();
    } catch (err) {
        if (err instanceof AppError) {
            throw err;
        }
        logger.error(`Failed to recreate Elasticsearch indices: ${err.message}`);
        throw new AppError(`Elasticsearch index recreation failed: ${err.message}`, 503);
    }
};

export {
    client,
    STATION_INDEX,
    TRAIN_INDEX,
    initIndices,
    recreateIndices,
};
