const express = require('express');
const { timingSafeEqual } = require('node:crypto');
const AppError = require('../services/errors');
const { rules } = require('../services/validation');
const { title, description } = require('../config/restRules.json');
const { enumField, integerField, stringField } = require('../services/restValidation');
const createRestStore = require('../services/restStore');
const createRestResourceController = require('../controllers/restResourceController');

function restApi(token, checkLog) {
  const router = express.Router();
  const targetFormat = enumField(rules.allowedTargetFormats);
  const status = enumField(rules.allowedStatuses);
  const titleField = { validate: stringField(title) };
  const resourceId = integerField(1, Number.MAX_SAFE_INTEGER);
  const relationField = { validate: (value, field) => value === null ? null : resourceId(value, field), defaultValue: null };

  const resources = {
    images: {
      searchField: 'filename',
      filters: { targetFormat, status },
      relations: { presetId: 'presets', batchId: 'batches' },
      schema: {
        filename: { validate: stringField(rules.filename, /[\u0000-\u001f\u007f/\\]/) },
        originalFormat: { validate: enumField(rules.allowedOriginalFormats) },
        targetFormat: { validate: targetFormat },
        width: { validate: integerField(rules.dimensions.minWidth, rules.dimensions.maxWidth) },
        height: { validate: integerField(rules.dimensions.minHeight, rules.dimensions.maxHeight) },
        filter: { validate: enumField(rules.allowedFilters) },
        status: { validate: status },
        presetId: relationField,
        batchId: relationField
      }
    },
    presets: {
      searchField: 'name',
      filters: { targetFormat },
      schema: {
        name: titleField,
        targetFormat: { validate: targetFormat },
        width: { validate: integerField(rules.dimensions.minWidth, rules.dimensions.maxWidth) },
        height: { validate: integerField(rules.dimensions.minHeight, rules.dimensions.maxHeight) },
        filter: { validate: enumField(rules.allowedFilters) }
      }
    },
    batches: {
      searchField: 'name',
      filters: {},
      schema: {
        name: titleField,
        description: { validate: stringField(description) }
      }
    }
  };

  function requireToken(req, res, next) {
    const match = req.get('authorization')?.match(/^Bearer (\S+)$/i);
    const supplied = Buffer.from(match?.[1] || '');
    const expected = Buffer.from(token || '');
    if (expected.length && supplied.length === expected.length && timingSafeEqual(supplied, expected)) {
      return next();
    }
    res.set('WWW-Authenticate', 'Bearer realm="image-converter"');
    next(new AppError(401, 'UNAUTHORIZED', 'Требуется действительный токен доступа.'));
  }

  const json = express.json({ limit: '16kb', strict: true });
  router.use(checkLog);
  const controllers = {};
  for (const [name, resource] of Object.entries(resources)) {
    Object.assign(resource, { name, store: createRestStore() });
    controllers[name] = createRestResourceController(resource, resources);
  }
  router.get('/presets/:id/images', (req, res) =>
    controllers.images.listRelated(req, res, resources.presets, 'presetId')
  );
  router.get('/batches/:id/images', (req, res) =>
    controllers.images.listRelated(req, res, resources.batches, 'batchId')
  );
  for (const [name, controller] of Object.entries(controllers)) {
    router.route(`/${name}`).get(controller.list).post(requireToken, json, controller.create);
    router.route(`/${name}/:id`)
      .get(controller.item)
      .put(requireToken, json, controller.update)
      .patch(requireToken, json, controller.update)
      .delete(requireToken, controller.remove);
  }
  router.use((req, res, next) => next(new AppError(404, 'NOT_FOUND', 'Ресурс не найден.')));
  return router;
}

module.exports = restApi;
