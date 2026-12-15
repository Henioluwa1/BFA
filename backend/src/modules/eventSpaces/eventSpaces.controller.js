const EventSpacesService = require('./eventSpaces.service');
const ApiResponse = require('../../utils/apiResponse');

class EventSpacesController {
  static async list(req, res, next) { try { return ApiResponse.success(res, { message: 'Event spaces retrieved.', data: await EventSpacesService.list(req.params.propertyId, req.user) }); } catch (err) { next(err); } }
  static async get(req, res, next) { try { return ApiResponse.success(res, { message: 'Event space retrieved.', data: await EventSpacesService.get(req.params.id, req.user) }); } catch (err) { next(err); } }
  static async create(req, res, next) { try { return ApiResponse.created(res, { message: 'Event space created.', data: await EventSpacesService.create(req.params.propertyId, req.body || {}, req.user, req) }); } catch (err) { next(err); } }
  static async update(req, res, next) { try { return ApiResponse.success(res, { message: 'Event space updated.', data: await EventSpacesService.update(req.params.id, req.body || {}, req.user) }); } catch (err) { next(err); } }
  static async uploadMedia(req, res, next) { try { return ApiResponse.created(res, { message: 'Event-space media uploaded.', data: await EventSpacesService.uploadMedia(req.params.id, req.body?.images || req.body, req.user) }); } catch (err) { next(err); } }
  static async getMedia(req, res, next) { try { return ApiResponse.success(res, { message: 'Event-space media retrieved.', data: await EventSpacesService.getMedia(req.params.id, req.user) }); } catch (err) { next(err); } }
}

module.exports = EventSpacesController;
