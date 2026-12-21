'use strict'

module.exports = function install (app) {
	app.addHook('onRoute', function (route) {
		const policy = route.config?.concurrency
		if (policy === undefined) return
		for (const key of ['limit', 'queue', 'timeoutMs']) {
			if (!Number.isSafeInteger(policy?.[key]) || policy[key] < (key === 'queue' ? 0 : 1)) {
				throw new TypeError('Invalid concurrency.' + key)
			}
		}
		const { limit, queue, timeoutMs } = policy
		let active = 0
		const line = []
		function admit (request, reply, done) {
			const stream = reply.raw
			let slot = false
			let timer
			let ended = false
			function cleanup () {
				stream.off('finish', release).off('close', release)
				clearTimeout(timer)
			}
			function release () {
				if (ended) return
				ended = true
				cleanup()
				if (slot) {
					active--
					line.shift()?.()
				} else {
					const idx = line.indexOf(take)
					if (idx !== -1) line.splice(idx, 1)
				}
			}
			function take () {
				clearTimeout(timer)
				active++
				slot = true
				done()
			}
			if (active >= limit && line.length >= queue) {
				return reply.code(429).send({ code: 'QUEUE_FULL' })
			}
			stream.once('finish', release).once('close', release)
			if (active < limit) return take()
			line.push(take)
			timer = setTimeout(() => {
				release()
				reply.code(503).send({ code: 'QUEUE_TIMEOUT' })
			}, timeoutMs)
		}
		route.preHandler = [admit].concat(route.preHandler || [])
	})
}
