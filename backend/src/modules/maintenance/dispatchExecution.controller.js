const DispatchExecutionService = require('./dispatchExecution.service');
const PrivateStorageService = require('./privateStorage.service');
const ApiResponse = require('../../utils/apiResponse');

class DispatchExecutionController {
  static async getIdentityCandidates(req, res, next) {
    try {
      const data = await DispatchExecutionService.getIdentityCandidates(req.user);
      return ApiResponse.success(res, { message: 'Technician identity candidates retrieved', data });
    } catch (err) {
      next(err);
    }
  }

  static async confirmIdentityMapping(req, res, next) {
    try {
      const data = await DispatchExecutionService.confirmIdentityMapping(req.body, req.user, req);
      return ApiResponse.success(res, { message: 'Technician identity mapping confirmed', data });
    } catch (err) {
      next(err);
    }
  }

  static async unlinkIdentityMapping(req, res, next) {
    try {
      const data = await DispatchExecutionService.unlinkIdentityMapping(req.body, req.user, req);
      return ApiResponse.success(res, { message: 'Technician identity mapping unlinked', data });
    } catch (err) {
      next(err);
    }
  }

  static async getMyAssignments(req, res, next) {
    try {
      const data = await DispatchExecutionService.getMyAssignments(req.user);
      return ApiResponse.success(res, { message: 'Assigned maintenance jobs retrieved', data });
    } catch (err) {
      next(err);
    }
  }

  static async getOverdueDispatches(req, res, next) {
    try {
      const data = await DispatchExecutionService.getOverdueDispatches(req.user, req.query);
      return ApiResponse.success(res, { message: 'Overdue dispatches retrieved', data });
    } catch (err) {
      next(err);
    }
  }

  static async getExecutionTimeline(req, res, next) {
    try {
      const data = await DispatchExecutionService.getExecutionTimeline(req.params.id, req.user);
      return ApiResponse.success(res, { message: 'Execution timeline retrieved', data });
    } catch (err) {
      next(err);
    }
  }

  static async acceptDispatch(req, res, next) {
    try {
      const data = await DispatchExecutionService.acceptDispatch(req.params.id, req.user, req);
      return ApiResponse.success(res, { message: 'Dispatch assignment accepted', data });
    } catch (err) {
      next(err);
    }
  }

  static async rejectDispatch(req, res, next) {
    try {
      const data = await DispatchExecutionService.rejectDispatch(req.params.id, req.body || {}, req.user, req);
      return ApiResponse.success(res, { message: 'Dispatch assignment rejected', data });
    } catch (err) {
      next(err);
    }
  }

  static async recordArrival(req, res, next) {
    try {
      const data = await DispatchExecutionService.recordArrival(req.params.id, req.body || {}, req.user, req);
      return ApiResponse.success(res, { message: 'Technician arrival recorded', data });
    } catch (err) {
      next(err);
    }
  }

  static async submitGeofenceException(req, res, next) {
    try {
      const data = await DispatchExecutionService.submitGeofenceException(req.params.id, req.body || {}, req.user, req);
      return ApiResponse.created(res, { message: 'Geofence exception submitted for manager review', data });
    } catch (err) {
      next(err);
    }
  }

  static async reviewGeofenceException(req, res, next) {
    try {
      const data = await DispatchExecutionService.reviewGeofenceException(req.params.id, req.params.exId, req.body || {}, req.user, req);
      return ApiResponse.success(res, { message: 'Geofence exception reviewed', data });
    } catch (err) {
      next(err);
    }
  }

  static async recordProgress(req, res, next) {
    try {
      const data = await DispatchExecutionService.recordProgress(req.params.id, req.body || {}, req.user, req);
      return ApiResponse.created(res, { message: 'Field progress recorded', data });
    } catch (err) {
      next(err);
    }
  }

  static async submitEvidenceExemption(req, res, next) {
    try {
      const data = await DispatchExecutionService.submitEvidenceExemption(req.params.id, req.body || {}, req.user, req);
      return ApiResponse.created(res, { message: 'Evidence exemption submitted for review', data });
    } catch (err) {
      next(err);
    }
  }

  static async reviewEvidenceExemption(req, res, next) {
    try {
      const data = await DispatchExecutionService.reviewEvidenceExemption(req.params.id, req.params.exId, req.body || {}, req.user, req);
      return ApiResponse.success(res, { message: 'Evidence exemption reviewed', data });
    } catch (err) {
      next(err);
    }
  }

  static async submitCompletionReport(req, res, next) {
    try {
      const data = await DispatchExecutionService.submitCompletionReport(req.params.id, req.body || {}, req.user, req);
      return ApiResponse.created(res, { message: 'Completion report submitted for manager resolution', data });
    } catch (err) {
      next(err);
    }
  }

  static async escalateDispatch(req, res, next) {
    try {
      const data = await DispatchExecutionService.escalateDispatch(req.params.id, req.body || {}, req.user, req);
      return ApiResponse.success(res, { message: 'Maintenance dispatch escalated', data });
    } catch (err) {
      next(err);
    }
  }

  static async reconcileStorage(req, res, next) {
    try {
      const data = await PrivateStorageService.reconcileAndCleanup(req.body || {});
      return ApiResponse.success(res, { message: 'Private storage reconciliation completed', data });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = DispatchExecutionController;
