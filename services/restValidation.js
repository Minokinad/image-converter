const AppError = require('./errors');
const { isRecord, parseId } = require('./validation');
const { search, pagination } = require('../config/restRules.json');

function invalid(field, requirement, code = 'INVALID_INPUT') {
  return new AppError(400, code, `Поле «${field}» ${requirement}.`);
}

function stringField({ minLength, maxLength }, forbidden = /[\u0000-\u001f\u007f]/) {
  return (value, field) => {
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (typeof value !== 'string' || trimmed.length < minLength || trimmed.length > maxLength || forbidden.test(value)) {
      throw invalid(field, `должно быть строкой длиной от ${minLength} до ${maxLength} без запрещённых символов`);
    }
    return trimmed;
  };
}

function enumField(allowed) {
  return (value, field) => {
    if (!allowed.includes(value)) throw invalid(field, `допускает значения ${allowed.join(', ')}`);
    return value;
  };
}

function integerField(min, max) {
  return (value, field) => {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw invalid(field, `должно быть целым числом от ${min} до ${max}`);
    }
    return value;
  };
}

function readId(raw) {
  const id = parseId(raw);
  if (id === null) throw invalid('id', 'должно быть положительным целым числом', 'INVALID_ID');
  return id;
}

function readBody(body, schema, method) {
  if (!isRecord(body) || Object.keys(body).length === 0) {
    throw new AppError(400, 'INVALID_INPUT', 'Ожидается непустой объект JSON.');
  }
  for (const field of Object.keys(body)) {
    if (!Object.hasOwn(schema, field)) throw invalid(field, 'не разрешено');
  }

  const data = {};
  for (const [field, rule] of Object.entries(schema)) {
    if (Object.hasOwn(body, field)) {
      data[field] = rule.validate(body[field], field);
    } else if (method !== 'PATCH') {
      if (!Object.hasOwn(rule, 'defaultValue')) throw invalid(field, 'обязательно');
      data[field] = rule.defaultValue;
    }
  }
  return data;
}

function readQuery(query, filters) {
  for (const key of Object.keys(query)) {
    if (!['page', 'limit', 'q'].includes(key) && !Object.hasOwn(filters, key)) {
      throw invalid(key, 'не поддерживается в строке запроса', 'INVALID_QUERY');
    }
  }

  function pageParam(name, fallback, max) {
    if (query[name] === undefined) return fallback;
    const value = parseId(query[name]);
    if (value === null || value > max) {
      throw invalid(name, `должно быть целым числом от 1 до ${max}`, 'INVALID_QUERY');
    }
    return value;
  }

  try {
    const values = Object.entries(filters).filter(([field]) => Object.hasOwn(query, field));
    return {
      page: pageParam('page', 1, Number.MAX_SAFE_INTEGER),
      limit: pageParam('limit', pagination.pageSize, pagination.maxPageSize),
      q: query.q === undefined ? '' : stringField(search)(query.q, 'q').toLowerCase(),
      filters: Object.fromEntries(values.map(([field, validate]) => [field, validate(query[field], field)]))
    };
  } catch (error) {
    if (error.code === 'INVALID_INPUT') error.code = 'INVALID_QUERY';
    throw error;
  }
}

module.exports = { enumField, integerField, readBody, readId, readQuery, stringField };
