// Entrada da Vercel: usa o build do tsc, que preserva os metadados de decorators (TypeORM/tsyringe)
module.exports = require('../dist/serverless').default;
