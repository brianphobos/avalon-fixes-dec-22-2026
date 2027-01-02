const pkg = require('../../../package.json')
const commitHash = require('../../commitHash').resolve()

module.exports = {
    init: (app) => {
        /**
         * @api {get} /version Node Version
         * @apiName version
         * @apiGroup Blockchain
         *
         * @apiSuccess {String} chain   Chain name (Dryft)
         * @apiSuccess {String} network Chain ID the node follows (dryft-1)
         * @apiSuccess {String} version The node package version (e.g. "2.4.0")
         * @apiSuccess {String} commit  Short git commit hash of the build
         */
        app.get('/version', (req, res) => {
            res.send({ chain: 'Dryft', network: typeof chain.networkId === 'function' ? chain.networkId() : null, version: pkg.version, commit: commitHash })
        })
    }
}
