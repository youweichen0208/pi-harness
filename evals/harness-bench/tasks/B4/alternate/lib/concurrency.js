'use strict'

class Semaphore {
	constructor (options) {
		if (!options || ![options.limit, options.queue, options.timeoutMs].every(Number.isInteger) ||
			options.limit <= 0 || options.queue < 0 || options.timeoutMs <= 0) {
			throw new TypeError('Invalid concurrency policy')
		}
		this.slots = options.limit
		this.max = options.queue
		this.ttl = options.timeoutMs
		this.waiters = new Set()
	}

	drain () {
		while (this.slots > 0 && this.waiters.size) {
			const next = this.waiters.values().next().value
			this.waiters.delete(next)
			this.slots--
			next()
		}
	}

	enter (req, reply, next) {
		if (!this.slots && this.waiters.size === this.max) {
			reply.status(429).send({ code: 'QUEUE_FULL' })
			return
		}
		let timer
		const begin = () => {
			clearTimeout(timer)
			next()
		}
		const end = () => {
			clearTimeout(timer)
			reply.raw.removeListener('finish', end)
			reply.raw.removeListener('close', end)
			if (!this.waiters.delete(begin)) this.slots++
			this.drain()
		}
		reply.raw.on('finish', end)
		reply.raw.on('close', end)
		this.waiters.add(begin)
		timer = setTimeout(() => {
			end()
			reply.status(503).send({ code: 'QUEUE_TIMEOUT' })
		}, this.ttl)
		this.drain()
	}
}

module.exports = instance => {
	instance.addHook('onRoute', opts => {
		if (opts.config?.concurrency === undefined) return
		const semaphore = new Semaphore(opts.config.concurrency)
		const prior = opts.preHandler ? [opts.preHandler].flat() : []
		opts.preHandler = [semaphore.enter.bind(semaphore), ...prior]
	})
}
