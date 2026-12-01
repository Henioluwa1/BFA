const OwnerOperationsService = require('./ownerOperations.service');

class OwnerOperationsController {
  static async getDashboard(req, res, next) {
    try {
      const data = await OwnerOperationsService.getDashboardSummary(req.user);
      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async listStaff(req, res, next) {
    try {
      const data = await OwnerOperationsService.listEligibleStaff(req.query, req.user);
      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async createStaff(req, res, next) {
    try {
      const data = await OwnerOperationsService.createStaffAccount(req.body, req.user, req);
      res.status(201).json({ success: true, message: 'Staff account created successfully.', data });
    } catch (err) {
      next(err);
    }
  }

  static async updateStaff(req, res, next) {
    try {
      const data = await OwnerOperationsService.updateStaffAccount(req.params.id, req.body, req.user, req);
      res.json({ success: true, message: 'Staff account updated successfully.', data });
    } catch (err) {
      next(err);
    }
  }

  static async getOperations(req, res, next) {
    try {
      const data = await OwnerOperationsService.getOperationsCatalogueWithAssignments(req.user);
      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async previewAssignAll(req, res, next) {
    try {
      const data = await OwnerOperationsService.previewAssignAll(req.params.id, req.user);
      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }

  static async assignAll(req, res, next) {
    try {
      const data = await OwnerOperationsService.assignAllEligible(
        { userId: req.params.id, reason: req.body?.reason },
        req.user,
        req
      );
      res.json({ success: true, message: 'All eligible operations assigned successfully.', data });
    } catch (err) {
      next(err);
    }
  }

  static async assignOperations(req, res, next) {
    try {
      const data = await OwnerOperationsService.assignOperations(
        {
          userId: req.body?.userId,
          operationKeys: req.body?.operationKeys,
          method: req.body?.method || 'SELECTIVE',
          reason: req.body?.reason,
        },
        req.user,
        req
      );
      res.json({ success: true, message: 'Operational responsibilities updated.', data });
    } catch (err) {
      next(err);
    }
  }

  static async unassignOperation(req, res, next) {
    try {
      const data = await OwnerOperationsService.unassignOperation(
        { operationKey: req.params.operationKey, reason: req.body?.reason },
        req.user,
        req
      );
      res.json({ success: true, message: 'Operation unassigned.', data });
    } catch (err) {
      next(err);
    }
  }

  static async getHistory(req, res, next) {
    try {
      const data = await OwnerOperationsService.getAssignmentHistory(req.query, req.user);
      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = OwnerOperationsController;
