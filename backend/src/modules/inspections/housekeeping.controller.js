const HousekeepingService = require('./housekeeping.service');
const { success } = require('../../core/responses/apiResponse');

class HousekeepingController {
  static async listTasks(req, res, next) {
    try {
      const data = await HousekeepingService.listTasks(req.query, req.user);
      return success(res, data, 'Housekeeping tasks retrieved successfully');
    } catch (err) {
      return next(err);
    }
  }

  static async getTaskDetail(req, res, next) {
    try {
      const data = await HousekeepingService.getTaskDetail(req.params.taskId, req.user);
      return success(res, data, 'Housekeeping task detail retrieved');
    } catch (err) {
      return next(err);
    }
  }

  static async createTask(req, res, next) {
    try {
      const data = await HousekeepingService.createTask(req.body, req.user, req);
      return success(res, data, 'Housekeeping task created successfully', 201);
    } catch (err) {
      return next(err);
    }
  }

  static async getEligibleAttendants(req, res, next) {
    try {
      const data = await HousekeepingService.getEligibleAttendants(req.query.propertyId, req.user);
      return success(res, data, 'Eligible housekeeping attendants retrieved');
    } catch (err) {
      return next(err);
    }
  }

  static async assignTask(req, res, next) {
    try {
      const data = await HousekeepingService.assignTask(req.params.taskId, req.body, req.user, req);
      return success(res, data, 'Housekeeping task assigned successfully');
    } catch (err) {
      return next(err);
    }
  }

  static async acceptTask(req, res, next) {
    try {
      const data = await HousekeepingService.acceptTask(req.params.taskId, req.user, req);
      return success(res, data, 'Housekeeping task accepted');
    } catch (err) {
      return next(err);
    }
  }

  static async startCleaning(req, res, next) {
    try {
      const data = await HousekeepingService.startCleaning(req.params.taskId, req.user, req);
      return success(res, data, 'Cleaning started');
    } catch (err) {
      return next(err);
    }
  }

  static async updateChecklistItem(req, res, next) {
    try {
      const data = await HousekeepingService.updateChecklistItem(req.params.taskId, req.params.itemId, req.body, req.user);
      return success(res, data, 'Checklist item updated');
    } catch (err) {
      return next(err);
    }
  }

  static async recordProgress(req, res, next) {
    try {
      const data = await HousekeepingService.recordProgress(req.params.taskId, req.body, req.user);
      return success(res, data, 'Cleaning progress recorded');
    } catch (err) {
      return next(err);
    }
  }

  static async uploadEvidence(req, res, next) {
    try {
      const data = await HousekeepingService.uploadEvidence(req.params.taskId, req.file, req.body, req.user);
      return success(res, data, 'Evidence uploaded successfully', 201);
    } catch (err) {
      return next(err);
    }
  }

  static async streamEvidence(req, res, next) {
    try {
      const { ev, absPath } = await HousekeepingService.getEvidenceStreamInfo(req.params.taskId, req.params.evidenceId, req.user);
      res.setHeader('Content-Type', ev.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename="${ev.original_filename}"`);
      return res.sendFile(absPath);
    } catch (err) {
      return next(err);
    }
  }

  static async submitEvidenceExemption(req, res, next) {
    try {
      const data = await HousekeepingService.submitEvidenceExemption(req.params.taskId, req.body, req.user);
      return success(res, data, 'Evidence exemption submitted', 201);
    } catch (err) {
      return next(err);
    }
  }

  static async reviewEvidenceExemption(req, res, next) {
    try {
      const data = await HousekeepingService.reviewEvidenceExemption(req.params.taskId, req.params.exemptionId, req.body, req.user);
      return success(res, data, 'Evidence exemption reviewed');
    } catch (err) {
      return next(err);
    }
  }

  static async submitForInspection(req, res, next) {
    try {
      const data = await HousekeepingService.submitForInspection(req.params.taskId, req.body, req.user, req);
      return success(res, data, 'Task submitted for inspection');
    } catch (err) {
      return next(err);
    }
  }

  static async inspectTask(req, res, next) {
    try {
      const data = await HousekeepingService.inspectTask(req.params.taskId, req.body, req.user, req);
      return success(res, data, 'Housekeeping inspection recorded');
    } catch (err) {
      return next(err);
    }
  }

  static async reportDefect(req, res, next) {
    try {
      const data = await HousekeepingService.reportDefect(req.params.taskId, req.body, req.user, req);
      return success(res, data, 'Maintenance defect reported and linked', 201);
    } catch (err) {
      return next(err);
    }
  }

  static async listChecklistTemplates(req, res, next) {
    try {
      const data = await HousekeepingService.listChecklistTemplates(req.query, req.user);
      return success(res, data, 'Checklist templates retrieved');
    } catch (err) {
      return next(err);
    }
  }

  static async createChecklistTemplate(req, res, next) {
    try {
      const data = await HousekeepingService.createChecklistTemplate(req.body, req.user);
      return success(res, data, 'Checklist template item created', 201);
    } catch (err) {
      return next(err);
    }
  }

  static async deleteChecklistTemplate(req, res, next) {
    try {
      const data = await HousekeepingService.deleteChecklistTemplate(req.params.templateId, req.user);
      return success(res, data, 'Checklist template item removed');
    } catch (err) {
      return next(err);
    }
  }

  static async escalateOverdueTasks(req, res, next) {
    try {
      const data = await HousekeepingService.escalateOverdueTasks(req.user);
      return success(res, data, 'Overdue housekeeping tasks escalated');
    } catch (err) {
      return next(err);
    }
  }

  static async getFrontOfficeReadinessSummary(req, res, next) {
    try {
      const data = await HousekeepingService.getFrontOfficeReadinessSummary(req.query, req.user);
      return success(res, data, 'Unit readiness summary retrieved');
    } catch (err) {
      return next(err);
    }
  }

  static async getReportingMetrics(req, res, next) {
    try {
      const data = await HousekeepingService.getReportingMetrics(req.query, req.user);
      return success(res, data, 'Housekeeping reporting metrics retrieved');
    } catch (err) {
      return next(err);
    }
  }
}

module.exports = HousekeepingController;
