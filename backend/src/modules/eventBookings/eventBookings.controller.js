const EventBookingsService = require('./eventBookings.service');
const ApiResponse = require('../../utils/apiResponse');

class EventBookingsController {
  static async list(req, res, next) { try { return ApiResponse.success(res, { message: 'Event bookings retrieved.', data: await EventBookingsService.list({ propertyId: req.query.propertyId, eventSpaceId: req.query.eventSpaceId, fromDate: req.query.fromDate, toDate: req.query.toDate, user: req.user }) }); } catch (err) { next(err); } }
  static async create(req, res, next) { try { return ApiResponse.created(res, { message: 'Event booking created.', data: await EventBookingsService.create(req.body || {}, req.user, req) }); } catch (err) { next(err); } }
}

module.exports = EventBookingsController;
