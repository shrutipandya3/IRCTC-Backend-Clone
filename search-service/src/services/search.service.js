import logger from '../config/logger.js';
import { client as esClient, STATION_INDEX, TRAIN_INDEX } from '../config/elasticsearch.js';
import { AppError, BadRequestError, NotFoundError } from '../utils/error.js';

// Shared helper: map a Station payload into the strict stations index document
const buildStationDoc = (station) => ({
    id: station.id,
    name: station.name,
    code: station.code,
    city: station.city,
    state: station.state ?? null,
    createdAt: station.createdAt,
    updatedAt: station.updatedAt,
});

export const indexStation = async (data) => {
    // 1. Validate required station fields from the Kafka message payload
    if (!data?.id || !data?.code || !data?.name || !data?.city) {
        throw new BadRequestError(
            'Invalid STATION_CREATED payload: id, code, name, and city are required'
        );
    }

    // 2. Build station document matching the strict stations index mapping
    const stationDoc = buildStationDoc(data);

    // 3. Index station in Elasticsearch using station id as document _id (idempotent) and refresh immediately
    try {
        await esClient.index({
            index: STATION_INDEX,
            id: data.id,
            document: stationDoc,
            refresh: true,
        });
    } catch (err) {
        if (err instanceof AppError) {
            throw err;
        }
        logger.error(
            `[SearchService] Failed to index station id=${data.id} code=${data.code} error=${err.message}`
        );
        throw new AppError(`Failed to index station in Elasticsearch: ${err.message}`, 503);
    }

    // 4. Log successful indexing
    logger.info(`[SearchService] Station indexed id=${data.id} code=${data.code}`);
};

export const handleTrainCreated = async (data) => {
    if (!data?.id || !data?.trainNumber) {
        throw new BadRequestError('Invalid TRAIN_CREATED payload: id and trainNumber are required');
    }
    logger.info(`[SearchService] TRAIN_CREATED received id=${data.id} trainNumber=${data.trainNumber}`);
};

export const indexTrainRoute = async (data) => {
    // 1. Extract train and route info from the message and check both are available
    const { route, train } = data || {};
    if (!train?.id || !route?.id || !Array.isArray(route.routeStations) || route.routeStations.length === 0) {
        throw new BadRequestError(
            'Invalid ROUTE_CREATED payload: train, route, and non-empty routeStations are required'
        );
    }

    // 2. Create seat summary (LOWER, MIDDLE, UPPER, SIDE_LOWER, SIDE_UPPER, total) by looping over train.seats
    const seats = Array.isArray(train.seats) ? train.seats : [];
    const seatSummary = {
        LOWER: 0,
        MIDDLE: 0,
        UPPER: 0,
        SIDE_LOWER: 0,
        SIDE_UPPER: 0,
        total: 0,
    };

    for (const seat of seats) {
        if (seat?.seatType && Object.prototype.hasOwnProperty.call(seatSummary, seat.seatType)) {
            seatSummary[seat.seatType] += 1;
        }
        seatSummary.total += 1;
    }

    // 3. Map route stations and seats into the strict trains index document (schedules is empty array for now)
    const mappedStations = [...route.routeStations]
        .sort((a, b) => a.sequenceNumber - b.sequenceNumber)
        .map((rs) => ({
            stationId: rs.stationId ?? rs.station?.id,
            stationName: rs.station?.name ?? '',
            stationCode: rs.station?.code ?? '',
            city: rs.station?.city ?? '',
            sequenceNumber: rs.sequenceNumber,
            arrivalTime: rs.arrivalTime ?? null,
            departureTime: rs.departureTime ?? null,
            distanceFromOrigin: rs.distanceFromOrigin ?? 0,
        }));

    const mappedSeats = seats.map((seat) => ({
        id: seat.id,
        seatNumber: seat.seatNumber,
        seatType: seat.seatType,
        price: seat.price,
    }));

    const trainDoc = {
        id: train.id,
        trainNumber: train.trainNumber,
        trainName: train.trainName,
        coachName: train.coachName,
        totalSeats: train.totalSeats,
        createdAt: train.createdAt,
        updatedAt: train.updatedAt,
        route: {
            id: route.id,
            stations: mappedStations,
        },
        schedules: [],
        seats: mappedSeats,
        seatSummary,
    };

    // 4. Store the train document in trains index with id: train.id and refresh: true
    try {
        await esClient.index({
            index: TRAIN_INDEX,
            id: train.id,
            document: trainDoc,
            refresh: true,
        });
    } catch (err) {
        if (err instanceof AppError) {
            throw err;
        }
        logger.error(
            `[SearchService] Failed to index train route trainId=${train.id} routeId=${route.id} error=${err.message}`
        );
        throw new AppError(`Failed to index train route in Elasticsearch: ${err.message}`, 503);
    }

    // 5. Loop over routeStations and add any missing station to stations index using client.create()
    for (const rs of route.routeStations) {
        const station = rs.station;
        const stationId = station?.id ?? rs.stationId;
        if (!station || !stationId) {
            continue;
        }

        try {
            // create() succeeds only if _id does not exist; throws 409 conflict if already present
            await esClient.create({
                index: STATION_INDEX,
                id: station.id,
                document: buildStationDoc(station),
                refresh: true,
            });
            logger.info(`[SearchService] Missing station added to index id=${station.id} code=${station.code}`);
        } catch (err) {
            // 409 means the station already exists in stations index, so skip it cleanly
            if (err?.meta?.statusCode === 409 || err?.statusCode === 409) {
                continue;
            }
            logger.error(
                `[SearchService] Failed to create missing station id=${station.id} error=${err.message}`
            );
            throw new AppError(`Failed to ensure station in Elasticsearch: ${err.message}`, 503);
        }
    }

    // 6. Log successful train route indexing
    logger.info(
        `[SearchService] Train route indexed trainId=${train.id} routeId=${route.id} stops=${mappedStations.length}`
    );
};

export const indexTrainSchedule = async (data) => {
    // 1. Extract schedule and train details from the SCHEDULE_CREATED Kafka payload
    const scheduleData = data?.schedule || data;
    const trainId = data?.train?.id || scheduleData?.trainId || data?.trainId;
    const scheduleId = scheduleData?.id;
    const departureDate = scheduleData?.departureDate ?? scheduleData?.departureTime;
    const status = scheduleData?.status || 'ACTIVE';

    // 2. Validate required schedule fields before calling Elasticsearch
    if (!trainId || !scheduleId || !departureDate) {
        throw new BadRequestError(
            'Invalid SCHEDULE_CREATED payload: trainId, schedule.id, and departureDate are required'
        );
    }

    // 3. Build schedule object matching the strict trains.schedules mapping
    const scheduleEntry = {
        id: scheduleId,
        departureDate,
        status,
    };

    // 4. Update the existing train document by trainId using a Painless script:
    //    - initialize schedules to [] if null
    //    - replace the existing entry if a schedule with the same id is already present
    //    - otherwise append the new schedule, and refresh: true immediately
    try {
        await esClient.update({
            index: TRAIN_INDEX,
            id: trainId,
            refresh: true,
            script: {
                lang: 'painless',
                source: `
                    if (ctx._source.schedules == null) {
                        ctx._source.schedules = [];
                    }
                    boolean found = false;
                    for (int i = 0; i < ctx._source.schedules.size(); i++) {
                        if (ctx._source.schedules[i].id == params.schedule.id) {
                            ctx._source.schedules[i] = params.schedule;
                            found = true;
                            break;
                        }
                    }
                    if (!found) {
                        ctx._source.schedules.add(params.schedule);
                    }
                `,
                params: {
                    schedule: scheduleEntry,
                },
            },
        });
    } catch (err) {
        if (err instanceof AppError) {
            throw err;
        }
        if (err?.meta?.statusCode === 404 || err?.statusCode === 404) {
            logger.error(
                `[SearchService] Train document not found in Elasticsearch trainId=${trainId} scheduleId=${scheduleId}`
            );
            throw new NotFoundError(`Train not found in search index with id ${trainId}`);
        }
        logger.error(
            `[SearchService] Failed to index schedule scheduleId=${scheduleId} trainId=${trainId} error=${err.message}`
        );
        throw new AppError(`Failed to update train schedule in Elasticsearch: ${err.message}`, 503);
    }

    // 5. Log successful schedule indexing
    logger.info(
        `[SearchService] Train schedule indexed scheduleId=${scheduleId} trainId=${trainId} departureDate=${departureDate}`
    );
};

export const resolveStation = async (input) => {
    // 1. Normalize input text; return empty array if blank
    const text = typeof input === 'string' ? input.trim() : '';
    if (!text) return [];

    try {
        // 2. Exact station code lookup (keyword is case-sensitive, so uppercase input first)
        const byCode = await esClient.search({
            index: STATION_INDEX,
            size: 1,
            query: { term: { 'code.keyword': text.toUpperCase() } },
        });
        if (byCode.hits.hits.length) {
            return [byCode.hits.hits[0]._source];
        }

        // 3. Fallback to station name / city search (edge_ngram prefix + typo tolerance)
        const res = await esClient.search({
            index: STATION_INDEX,
            size: 5,
            query: {
                multi_match: {
                    query: text,
                    fields: ['name^2', 'city'],
                    operator: 'and',
                    fuzziness: 'AUTO',
                    prefix_length: 1,
                },
            },
        });
        return res.hits.hits.map((h) => h._source);
    } catch (err) {
        if (err instanceof AppError) {
            throw err;
        }
        logger.error(
            `[SearchService] Failed to resolve station input="${text}" error=${err.message}`
        );
        throw new AppError(`Failed to resolve station in Elasticsearch: ${err.message}`, 503);
    }
};

export const searchTrains = async ({ from, to, date }) => {
    // 1. Validate required search inputs (from, to, date)
    const normalizedFrom = typeof from === 'string' ? from.trim() : '';
    const normalizedTo = typeof to === 'string' ? to.trim() : '';
    const normalizedDate = typeof date === 'string' ? date.trim() : '';

    if (!normalizedFrom || !normalizedTo || !normalizedDate) {
        throw new BadRequestError('from, to, and date are required');
    }

    // 2. Validate YYYY-MM-DD date format and reject invalid calendar dates (e.g. 2026-02-31)
    const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalizedDate);
    if (!dateMatch) {
        throw new BadRequestError('Invalid date format. Expected YYYY-MM-DD');
    }
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    const parsedDate = new Date(Date.UTC(year, month - 1, day));
    if (
        parsedDate.getUTCFullYear() !== year ||
        parsedDate.getUTCMonth() !== month - 1 ||
        parsedDate.getUTCDate() !== day
    ) {
        throw new BadRequestError('Invalid calendar date provided');
    }

    // 3. Resolve origin and destination stations to their station IDs
    const [fromStations, toStations] = await Promise.all([
        resolveStation(normalizedFrom),
        resolveStation(normalizedTo),
    ]);
    if (!fromStations.length || !toStations.length) {
        return [];
    }

    const fromIds = fromStations.map((s) => s.id);
    const toIds = toStations.map((s) => s.id);

    // 4. Search trains index matching both stations, ACTIVE schedule, and UTC departureDate
    let result;
    try {
        result = await esClient.search({
            index: TRAIN_INDEX,
            size: 200,
            _source: { excludes: ['seats'] }, // seats array is large and not needed for the list
            query: {
                bool: {
                    filter: [
                        {
                            nested: {
                                path: 'route.stations',
                                query: { terms: { 'route.stations.stationId': fromIds } },
                                inner_hits: { name: 'from_stop' },
                            },
                        },
                        {
                            nested: {
                                path: 'route.stations',
                                query: { terms: { 'route.stations.stationId': toIds } },
                                inner_hits: { name: 'to_stop' },
                            },
                        },
                        {
                            nested: {
                                path: 'schedules',
                                query: {
                                    bool: {
                                        filter: [
                                            { term: { 'schedules.status': 'ACTIVE' } },
                                            {
                                                range: {
                                                    'schedules.departureDate': {
                                                        gte: `${normalizedDate}||/d`,
                                                        lte: `${normalizedDate}||/d`, // full UTC day matching stored UTC midnight date
                                                        format: 'yyyy-MM-dd',
                                                        time_zone: 'UTC',
                                                    },
                                                },
                                            },
                                        ],
                                    },
                                },
                                inner_hits: { name: 'matching_schedules' },
                            },
                        },
                    ],
                },
            },
        });
    } catch (err) {
        if (err instanceof AppError) {
            throw err;
        }
        logger.error(
            `[SearchService] Train search failed from=${normalizedFrom} to=${normalizedTo} date=${normalizedDate} error=${err.message}`
        );
        throw new AppError(`Failed to search trains in Elasticsearch: ${err.message}`, 503);
    }

    // 5. Filter trains where origin stop appears before destination stop (sequenceNumber order)
    const trains = [];
    for (const hit of result.hits.hits) {
        const fromStops = hit.inner_hits.from_stop.hits.hits.map((h) => h._source);
        const toStops = hit.inner_hits.to_stop.hits.hits.map((h) => h._source);

        // earliest matching from-stop, latest matching to-stop
        const fromStop = fromStops.reduce((a, b) => (a.sequenceNumber <= b.sequenceNumber ? a : b));
        const toStop = toStops.reduce((a, b) => (a.sequenceNumber >= b.sequenceNumber ? a : b));

        if (fromStop.sequenceNumber < toStop.sequenceNumber) {
            trains.push({
                ...hit._source,
                fromStop,
                toStop,
                schedules: hit.inner_hits.matching_schedules.hits.hits.map((h) => h._source),
            });
        }
    }

    // 6. Log search result count and return up to 50 trains
    logger.info(
        `[SearchService] Train search completed from=${normalizedFrom} to=${normalizedTo} date=${normalizedDate} count=${trains.length}`
    );
    return trains.slice(0, 50);
};

export const autoComplete = async (q) => {
    // 1. Trim query text; return empty array if blank
    const text = typeof q === 'string' ? q.trim() : '';
    if (!text) return [];

    // 2. Query stations index with multi_match on edge_ngram autocomplete fields (code boosted ^3, name ^2, city)
    let result;
    try {
        result = await esClient.search({
            index: STATION_INDEX,
            size: 10,
            query: {
                multi_match: {
                    query: text,
                    fields: ['code^3', 'name^2', 'city'],
                    operator: 'and',
                },
            },
        });
    } catch (err) {
        if (err instanceof AppError) {
            throw err;
        }
        logger.error(
            `[SearchService] Station autocomplete failed query="${text}" error=${err.message}`
        );
        throw new AppError(`Failed to autocomplete stations in Elasticsearch: ${err.message}`, 503);
    }

    // 3. Extract and return matched station documents
    const stations = result.hits.hits.map((h) => h._source);
    logger.info(
        `[SearchService] Station autocomplete completed query="${text}" count=${stations.length}`
    );
    return stations;
};
