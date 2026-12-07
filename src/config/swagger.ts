import swaggerJsdoc from 'swagger-jsdoc';
import { log } from './logger';

const options = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Order API',
      version: '1.0.0',
      description: 'API de pedidos simples',
    },
    servers: [
      {
        url: 'http://localhost:3000',
        description: 'Servidor Local',
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
        },
      },
    },
    security: [
      {
        bearerAuth: [],
      },
    ],
  },
  apis: ['./src/api/routes/*.ts'], // Path to the API docs
};

// A documentação nunca pode impedir a API de subir
function buildSpecs(): object {
  try {
    return swaggerJsdoc(options);
  } catch (error: unknown) {
    log.warn('Swagger: falha ao gerar a documentação', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return options.definition;
  }
}

export const specs = buildSpecs();
