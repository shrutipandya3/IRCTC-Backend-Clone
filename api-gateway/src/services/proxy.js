// proxy.js
import axios from 'axios';
import { config } from '../config/config.js';
import { circuitBreakers } from './circuitBreaker.js';
import { asyncHandler } from '../utils/asyncHandler.js';


// Max time (ms) to wait for the downstream service.
// Without a timeout, a hanging service would never "fail", so the circuit breaker would never count it.
const REQUEST_TIMEOUT = 30 * 1000;

// Headers we must NOT copy from the incoming request to the outgoing request
// connection, keep-alive, transfer-encoding -> hop-by-hop headers (only valid for client <-> gateway connection)
// host                                      -> contains the gateway's host, not the service's host
const EXCLUDED_HEADERS = ['connection', 'keep-alive', 'transfer-encoding', 'host'];

/**
 * forwardRequest - sends the request to the actual service (through the circuit breaker)
 * @param {string}   serviceUrl     - base url of the service, e.g. http://localhost:4001
 * @param {string}   path           - transformed path, e.g. /auth/login
 * @param {string}   method         - GET / POST / PUT / PATCH / DELETE
 * @param {object}   data           - body (POST/PUT/PATCH) or query params (GET/DELETE)
 * @param {object}   headers        - already-cleaned headers
 * @param {object}   circuitBreaker - breaker of this service
 */
const forwardRequest = async (serviceUrl, path, method, data, headers, circuitBreaker) => {
    // Prepare the full url - ex. http://localhost:4001/auth/login
    const url = `${serviceUrl}${path}`;

    // Prepare the axios request config
    const requestConfig = {
        method,
        url,
        timeout: REQUEST_TIMEOUT,

        // content-length = undefined -> axios will calculate it again for the body it actually sends
        // (the body was already parsed by express.json(), so the original length can be wrong)
        headers: { ...headers, 'content-length': undefined },

        // Never throw for any HTTP status (404, 401, 500...) -> we get the response and pass it on to the client
        // Only network problems / timeouts will throw (those are what the circuit breaker counts as failures)
        validateStatus: () => true,

        // Follow max 5 redirects from the service, then stop (prevents infinite redirect loops)
        maxRedirects: 5,
    };

    const upperMethod = method.toUpperCase();
    if (upperMethod === 'GET' || upperMethod === 'DELETE') {
        // GET and DELETE -> no body, values go in the query string (?a=1&b=2)
        requestConfig.params = data;
    } else {
        // POST, PUT, PATCH... -> values go in the request body
        requestConfig.data = data;
    }

    // Circuit breaker decides: block the request (OPEN) or call this callback to hit the service
    return circuitBreaker.execute(() => axios(requestConfig));
};

/**
 * createProxy - returns an express middleware that proxies the request to a service
 * @param {string} serviceName - key in circuitBreakers, e.g. 'userService'
 */
const createProxy = (serviceName) => {
    // Get this service's circuit breaker based on service name
    const circuitBreaker = circuitBreakers[serviceName];
    const serviceUrl = config.services[serviceName]?.url;

    // Fail at server start (not at first request) if the name is wrong
    if (!circuitBreaker || !serviceUrl) {
        throw new Error(`Service "${serviceName}" is missing in config.services or its URL is not set in .env`);
    }

    // asyncHandler -> any error thrown below goes to error.middleware.js
    return asyncHandler(async (req, res) => {
        // ---------- Path transform ----------
        // ex. /api/users/auth/login?x=1 -> remove query string -> split by '/' -> ['api', 'users', 'auth', 'login']
        // filter(Boolean) removes the empty string created by the leading '/'
        const pathParts = req.originalUrl.split('?')[0].split('/').filter(Boolean);

        // Remove first 2 parts ('api' and the service name 'users') -> ['auth', 'login']
        // servicePath = /auth/login
        const servicePath = '/' + pathParts.slice(2).join('/');

        // ---------- Header cleanup (before forwarding) ----------
        const headers = { ...req.headers };
        EXCLUDED_HEADERS.forEach((header) => delete headers[header]);

        // GET/DELETE have no body -> send query params; others -> send body
        const method = req.method.toUpperCase();
        const data = method === 'GET' || method === 'DELETE' ? req.query : req.body;

        // ---------- Forward ----------
        const result = await forwardRequest(serviceUrl, servicePath, req.method, data, headers, circuitBreaker);

        // Forward Set-Cookie headers from downstream service (e.g. accessToken, refreshToken, otpSessionId)
        if (result.headers?.['set-cookie']) {
            res.setHeader('set-cookie', result.headers['set-cookie']);
        }

        // Send the service's response (status + body) back to the client as-is
        res.status(result.status).send(result.data);
    });
};

export { createProxy, forwardRequest };