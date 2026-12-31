import { createClient } from "redis";
import { config } from "./config.js";

export class Redis {
    static #instance = null;

    constructor() {
        if (Redis.#instance) {
            throw new Error("Use Redis.getInstance() instead of new Redis()");
        }
        this.client = createClient({
            url: config.redis.url,
            socket: {
                // Exponential backoff capped at 3s; stop retrying after 10 attempts
                reconnectStrategy: (retries) => {
                    if (retries > 10) {
                        return new Error("Redis: max reconnection attempts reached");
                    }
                    return Math.min(retries * 100, 3000);
                },
            },
        });

        // Without an "error" listener, a connection error crashes the process
        this.client.on("error", (err) => console.error("Redis error:", err.message));
        this.client.on("reconnecting", () => console.warn("Redis reconnecting..."));

        Redis.#instance = this;
    }

    static getInstance() {
        if (!Redis.#instance) {
            new Redis();
        }
        return Redis.#instance;
    }

    async connect() {
        if (!this.client.isOpen) {
            await this.client.connect();
        }
    }

    async disconnect() {
        if (this.client.isOpen) {
            await this.client.quit();
        }
    }
}

export const redis = Redis.getInstance();