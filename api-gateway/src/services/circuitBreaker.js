// circuitBreaker.js
import { config } from '../config/config.js';
import { ServiceUnavailableError } from '../utils/error.js'; // AppError subclass (503)

// The 3 possible states of the circuit breaker
const STATE = {
    CLOSED: 'CLOSED',       // Healthy - normal operation
    OPEN: 'OPEN',           // Broken - service down, fail fast
    HALF_OPEN: 'HALF_OPEN', // Testing recovery
};

class CircuitBreaker {
    /**
     * Constructor
     * @param {string} serviceName - name of the service this breaker protects
     * @param {number} threshold   - failures allowed before opening (default: from config file)
     * @param {number} timeout     - ms to wait before testing recovery (default: from config file)
     */
    constructor(
        serviceName,
        threshold = config.circuitBreaker.threshold, // 5, from config file
        timeout = config.circuitBreaker.timeoutMs    // 60000 ms, from config file
    ) {
        this.serviceName = serviceName;
        this.failureCount = 0;
        this.threshold = threshold;
        this.timeout = timeout;
        this.status = STATE.CLOSED;     // starts healthy (CLOSED / OPEN / HALF_OPEN)
        this.nextAttempt = Date.now();  // when we are allowed to try again
    }

    /**
     * execute - runs the request through the circuit breaker
     * @param {Function} request - async function that makes the HTTP call
     *                             e.g. () => axios.get(url)
     */
    async execute(request) {
        // If state is OPEN...
        if (this.status === STATE.OPEN) {
            // ...and timeout has not passed yet -> fail fast
            if (Date.now() < this.nextAttempt) {
                console.log(`[CircuitBreaker][${this.serviceName}] OPEN - request blocked`);
                // AppError subclass -> error.middleware.js will send a 503 response
                throw new ServiceUnavailableError(`${this.serviceName} service is unavailable`);
            }

            // ...else timeout passed -> move to HALF_OPEN and test with this request
            this.status = STATE.HALF_OPEN;
            console.log(`[CircuitBreaker][${this.serviceName}] State changed: OPEN -> HALF_OPEN (testing recovery)`);
        }

        // Try to hit the HTTP request
        try {
            const response = await request();
            // Request succeeded -> call onSuccess
            console.log(`[CircuitBreaker][${this.serviceName}] Request succeeded`);
            this.onSuccess();
            return response;
        } catch (error) {
            // Request failed -> call onFailure
            console.log(`[CircuitBreaker][${this.serviceName}] Request failed: ${error.message}`);
            this.onFailure();
            throw error; // let asyncHandler -> error.middleware.js handle the original error
        }
    }

    // onSuccess - called when a request succeeds
    onSuccess() {
        // Reset the failure count to 0
        this.failureCount = 0;

        // If HALF_OPEN, the test passed -> make it CLOSED
        if (this.status === STATE.HALF_OPEN) {
            this.status = STATE.CLOSED;
            console.log(`[CircuitBreaker][${this.serviceName}] State changed: HALF_OPEN -> CLOSED (service recovered)`);
        }
    }

    // onFailure - called when a request fails
    onFailure() {
        // Increase the failure count
        this.failureCount++;
        console.log(
            `[CircuitBreaker][${this.serviceName}] Failure count: ${this.failureCount}/${this.threshold}`
        );

        // If failures reached the threshold -> make it OPEN and set nextAttempt = now + timeout
        // (a failure during HALF_OPEN also lands here, since count is still >= threshold -> back to OPEN)
        if (this.failureCount >= this.threshold) {
            this.status = STATE.OPEN;
            this.nextAttempt = Date.now() + this.timeout;
            console.log(
                `[CircuitBreaker][${this.serviceName}] State changed: -> OPEN. ` +
                `Next attempt at ${new Date(this.nextAttempt).toISOString()}`
            );
        }
    }

    // getState - returns service, state, failureCount, nextAttempt
    getState() {
        return {
            service: this.serviceName,
            state: this.status,
            failureCount: this.failureCount,
            nextAttempt: this.nextAttempt,
        };
    }
}

// ---------------------------------------------------------------
// Create circuit breakers for all services (outside the class)
// ---------------------------------------------------------------
const circuitBreakers = Object.fromEntries(
  Object.keys(config.services).map((name) => [name, new CircuitBreaker(name)])
);

export { CircuitBreaker, circuitBreakers, STATE };
