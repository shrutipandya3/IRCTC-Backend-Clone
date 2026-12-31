import logger from '../config/logger.js';
import { db } from '../config/prisma.js';
import { ConflictError } from '../utils/error.js';
import adminProducer from '../kafka/producer/admin.producer.js';

export const createStation = async ({ code, name, city, state }) => {
    // 1. Normalize station fields to match the Prisma Station model
    const normalizedCode = code.trim().toUpperCase();
    const normalizedName = name.trim();
    const normalizedCity = city.trim();
    const normalizedState = state.trim();

    // 2. Check in DB if a station already exists with this code; if yes, throw ConflictError
    const existingStation = await db.client.station.findUnique({
        where: { code: normalizedCode },
    });
    if (existingStation) {
        throw new ConflictError(`Station already exists with code ${normalizedCode}`);
    }

    // 3. Create the station in Postgres (catch P2002 if name or concurrent code insert conflicts)
    let station;
    try {
        station = await db.client.station.create({
            data: {
                code: normalizedCode,
                name: normalizedName,
                city: normalizedCity,
                state: normalizedState,
            },
        });
    } catch (err) {
        if (err?.code === 'P2002') {
            throw new ConflictError('Station with this code or name already exists');
        }
        throw err;
    }

    // 4. Log that the station was created
    logger.info(`Station created id=${station.id} code=${station.code}`);

    // 5. Publish STATION_CREATED event to Kafka via adminProducer
    await adminProducer.publishStationCreated(station);

    // 6. Return the created station object
    return station;
};
