import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";
import { config } from "./config.js";

export class Database {
  static #instance = null;

  constructor() {
    if (Database.#instance) {
      throw new Error("Use Database.getInstance() instead of new Database()");
    }
    const adapter = new PrismaPg({
      connectionString: config.db.url,
    });
    this.client = new PrismaClient({ adapter });
    Database.#instance = this;
  }

  static getInstance() {
    if (!Database.#instance) {
      new Database();
    }
    return Database.#instance;
  }

  async connect() {
    await this.client.$connect();
  }

  async disconnect() {
    await this.client.$disconnect();
  }
}

export const db = Database.getInstance();