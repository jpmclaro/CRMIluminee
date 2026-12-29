import { migrate } from '../src/migrate.js';
await migrate(process.env.ADMIN_DATABASE_URL, process.env.APP_DB_PASSWORD);
console.log('Banco atualizado');
