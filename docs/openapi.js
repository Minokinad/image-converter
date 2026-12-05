const { rules } = require('../services/validation');
const { title, description, search, pagination } = require('../config/restRules.json');

const id = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const date = { type: 'string', format: 'date-time', readOnly: true };
const targetFormat = { type: 'string', enum: rules.allowedTargetFormats };
const status = { type: 'string', enum: rules.allowedStatuses };
const dimensions = {
  width: { type: 'integer', minimum: rules.dimensions.minWidth, maximum: rules.dimensions.maxWidth },
  height: { type: 'integer', minimum: rules.dimensions.minHeight, maximum: rules.dimensions.maxHeight }
};
const filter = { type: 'string', enum: rules.allowedFilters };
const text = bounds => ({ type: 'string', ...bounds });
const ref = name => ({ $ref: `#/components/schemas/${name}` });
const json = (schema, example) => ({
  'application/json': { schema, ...(example === undefined ? {} : { example }) }
});

const definitions = {
  images: {
    model: 'Image', tag: 'Задания',
    fields: {
      filename: text(rules.filename), originalFormat: { type: 'string', enum: rules.allowedOriginalFormats },
      targetFormat, ...dimensions, filter, status,
      presetId: { anyOf: [id, { type: 'null' }], default: null },
      batchId: { anyOf: [id, { type: 'null' }], default: null }
    },
    optional: ['presetId', 'batchId'],
    filters: { targetFormat, status },
    example: {
      filename: 'cover.png', originalFormat: 'png', targetFormat: 'webp',
      width: 1200, height: 800, filter: 'none', status: 'pending', presetId: null, batchId: null
    },
    patch: { status: 'completed' }
  },
  presets: {
    model: 'Preset', tag: 'Пресеты',
    fields: { name: text(title), targetFormat, ...dimensions, filter },
    filters: { targetFormat },
    example: { name: 'Обложка', targetFormat: 'webp', width: 1200, height: 800, filter: 'none' },
    patch: { filter: 'sepia' }
  },
  batches: {
    model: 'Batch', tag: 'Пакеты',
    fields: { name: text(title), description: text(description) },
    filters: {},
    example: { name: 'Каталог', description: 'Иллюстрации для сайта' },
    patch: { description: 'Серия обложек' }
  }
};

const responses = {
  400: ['Неверные данные или параметры запроса', 'INVALID_INPUT'],
  401: ['Токен отсутствует или недействителен', 'UNAUTHORIZED'],
  404: ['Ресурс не найден', 'NOT_FOUND'],
  409: ['Ресурс используется связанными заданиями', 'RESOURCE_IN_USE'],
  413: ['Тело запроса слишком большое', 'REQUEST_TOO_LARGE'],
  415: ['Представление тела запроса не поддерживается', 'UNSUPPORTED_MEDIA_TYPE'],
  500: ['Ошибка сервера или записи журнала', 'LOG_UNAVAILABLE']
};

const requestId = '4d46beed-d096-47d3-a00c-0bac69fe2fb1';

function errors(...codes) {
  return Object.fromEntries([...codes, 500].map(code => {
    const [description, exampleCode] = responses[code];
    const response = {
      description,
      content: json(ref('Error'), { error: true, message: description, status: code, code: exampleCode, requestId })
    };
    if (code === 401) {
      response.headers = { 'WWW-Authenticate': { schema: { type: 'string', example: 'Bearer realm="image-converter"' } } };
    }
    return [code, response];
  }));
}

const pathId = { name: 'id', in: 'path', required: true, schema: id, example: 1 };
const security = [{ BearerToken: [] }];
const body = (schema, example) => ({ required: true, content: json(schema, example) });
const schemas = {
  Error: {
    type: 'object',
    required: ['error', 'message', 'status', 'code', 'requestId'],
    properties: {
      error: { const: true }, message: { type: 'string' }, status: { type: 'integer' },
      code: { type: 'string' }, requestId: { type: 'string', format: 'uuid' }
    }
  }
};
const paths = {};

function sampleResource(example) {
  const date = '2026-12-05T12:00:00.000Z';
  return { id: 1, ...example, createdAt: date, updatedAt: date };
}

for (const [name, { model, tag, fields, optional = [], filters, example, patch }] of Object.entries(definitions)) {
  const timestamps = { createdAt: date, updatedAt: date };
  const sample = sampleResource(example);
  schemas[model] = {
    type: 'object', required: ['id', ...Object.keys(fields), ...Object.keys(timestamps)],
    properties: { id: { ...id, readOnly: true }, ...fields, ...timestamps }
  };
  schemas[model + 'Input'] = {
    type: 'object', additionalProperties: false,
    required: Object.keys(fields).filter(field => !optional.includes(field)), properties: fields
  };
  schemas[model + 'Patch'] = { type: 'object', additionalProperties: false, minProperties: 1, properties: fields };
  schemas[model + 'Page'] = {
    type: 'object', required: ['items', 'page', 'limit', 'total'],
    properties: {
      items: { type: 'array', items: ref(model) },
      page: id, limit: { ...id, maximum: pagination.maxPageSize }, total: { type: 'integer', minimum: 0 }
    }
  };

  const detail = { description: 'Запись', content: json(ref(model), sample) };
  const writeErrors = [400, 401, 413, 415];
  paths[`/${name}`] = {
    get: {
      tags: [tag], summary: 'Получить список', operationId: `list${model}`,
      parameters: listParameters(filters),
      responses: { 200: pageResponse(model, sample), ...errors(400) }
    },
    post: {
      tags: [tag], summary: 'Создать запись', operationId: `create${model}`, security,
      requestBody: body(ref(model + 'Input'), example),
      responses: {
        201: {
          ...detail, description: 'Запись создана',
          headers: { Location: { schema: { type: 'string', example: `/api/v1/${name}/1` } } }
        },
        ...errors(...writeErrors)
      }
    }
  };
  paths[`/${name}/{id}`] = {
    parameters: [pathId],
    get: {
      tags: [tag], summary: 'Получить запись по ID', operationId: `get${model}`,
      responses: { 200: detail, ...errors(400, 404) }
    },
    put: {
      tags: [tag], summary: 'Полностью заменить запись', operationId: `replace${model}`, security,
      description: 'Передайте все обязательные поля. У задания пропущенные ссылки обнуляются.',
      requestBody: body(ref(model + 'Input'), example),
      responses: { 200: detail, ...errors(...writeErrors, 404) }
    },
    patch: {
      tags: [tag], summary: 'Частично изменить запись', operationId: `patch${model}`, security,
      description: 'Передайте поля, которые нужно изменить. Чтобы удалить связь задания, передайте null.',
      requestBody: body(ref(model + 'Patch'), patch),
      responses: { 200: detail, ...errors(...writeErrors, 404) }
    },
    delete: {
      tags: [tag], summary: 'Удалить запись', operationId: `delete${model}`, security,
      responses: { 204: { description: 'Запись удалена, тело отсутствует' }, ...errors(400, 401, 404, ...(name === 'images' ? [] : [409])) }
    }
  };
}

function listParameters(filters) {
  const query = {
    page: { ...id, default: 1 },
    limit: { ...id, maximum: pagination.maxPageSize, default: pagination.pageSize },
    q: text(search),
    ...filters
  };
  const descriptions = {
    page: 'Номер страницы', limit: 'Размер страницы', q: 'Поиск подстроки без учёта регистра',
    targetFormat: 'Целевой формат изображения', status: 'Статус задания'
  };
  return Object.entries(query).map(([name, schema]) => ({ name, in: 'query', schema, description: descriptions[name] }));
}

function pageResponse(model, sample) {
  return {
    description: 'Страница результатов',
    content: json(ref(model + 'Page'), {
      items: [sample], page: 1, limit: pagination.pageSize, total: 1
    })
  };
}

for (const name of ['presets', 'batches']) {
  const { model, tag } = definitions[name];
  const relation = name === 'presets' ? 'presetId' : 'batchId';
  paths[`/${name}/{id}/images`] = {
    parameters: [pathId],
    get: {
      tags: [tag], summary: 'Получить связанные задания', operationId: `list${model}Images`,
      parameters: listParameters(definitions.images.filters),
      responses: {
        200: pageResponse('Image', { ...sampleResource(definitions.images.example), [relation]: 1 }),
        ...errors(400, 404)
      }
    }
  };
}

module.exports = {
  openapi: '3.1.0',
  info: {
    title: 'REST API конвертера изображений',
    version: '1.0.0',
    description: 'Практическое занятие № 2, вариант 8. Задания, пресеты и пакеты хранятся в памяти сервера. Для операций записи введите локальный токен через Authorize.'
  },
  servers: [{ url: '/api/v1' }],
  tags: Object.values(definitions).map(({ tag }) => ({ name: tag })),
  paths,
  components: {
    schemas,
    securitySchemes: {
      BearerToken: { type: 'http', scheme: 'bearer', description: 'Значение API_TOKEN на сервере.' }
    }
  }
};
