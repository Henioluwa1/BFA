const CrmService = require('./crm.service');

const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

class CrmController {
  static async getDashboard(req, res, next) {
    try { return ok(res, await CrmService.getDashboard(req.query, req.user)); } catch (e) { return next(e); }
  }
  static async listGuests(req, res, next) {
    try { return ok(res, await CrmService.listGuests(req.query, req.user)); } catch (e) { return next(e); }
  }
  static async getGuestProfile(req, res, next) {
    try { return ok(res, await CrmService.getGuestProfile(req.params.id, req.user)); } catch (e) { return next(e); }
  }
  static async updateGuestProfile(req, res, next) {
    try { return ok(res, await CrmService.updateGuestCrmProfile(req.params.id, req.body, req.user, req)); } catch (e) { return next(e); }
  }
  static async findDuplicates(req, res, next) {
    try { return ok(res, await CrmService.findDuplicateCandidates(req.params.id, req.user)); } catch (e) { return next(e); }
  }
  static async mergeGuests(req, res, next) {
    try { return ok(res, await CrmService.mergeGuests(req.body, req.user, req)); } catch (e) { return next(e); }
  }
  static async getGuestJourney(req, res, next) {
    try { return ok(res, await CrmService.getGuestJourney(req.params.id, req.user)); } catch (e) { return next(e); }
  }
  static async listCommunications(req, res, next) {
    try { return ok(res, await CrmService.listCommunications(req.query, req.user)); } catch (e) { return next(e); }
  }
  static async getCommunicationThread(req, res, next) {
    try { return ok(res, await CrmService.getCommunicationThread(req.params.id, req.user)); } catch (e) { return next(e); }
  }
  static async listServiceRequests(req, res, next) {
    try { return ok(res, await CrmService.listServiceRequests(req.query, req.user)); } catch (e) { return next(e); }
  }
  static async createServiceRequest(req, res, next) {
    try { return ok(res, await CrmService.createServiceRequest(req.body, req.user, req), 201); } catch (e) { return next(e); }
  }
  static async updateServiceRequest(req, res, next) {
    try { return ok(res, await CrmService.updateServiceRequestStatus(req.params.id, req.body, req.user, req)); } catch (e) { return next(e); }
  }
  static async listFeedback(req, res, next) {
    try { return ok(res, await CrmService.listFeedback(req.query, req.user)); } catch (e) { return next(e); }
  }
  static async submitFeedback(req, res, next) {
    try { return ok(res, await CrmService.submitFeedback(req.body, req.user, req), 201); } catch (e) { return next(e); }
  }
  static async listComplaints(req, res, next) {
    try { return ok(res, await CrmService.listComplaints(req.query, req.user)); } catch (e) { return next(e); }
  }
  static async createComplaint(req, res, next) {
    try { return ok(res, await CrmService.createComplaint(req.body, req.user, req), 201); } catch (e) { return next(e); }
  }
  static async updateComplaint(req, res, next) {
    try { return ok(res, await CrmService.updateComplaint(req.params.id, req.body, req.user, req)); } catch (e) { return next(e); }
  }
  static async listLoyaltyTiers(req, res, next) {
    try { return ok(res, await CrmService.listLoyaltyTiers(req.user)); } catch (e) { return next(e); }
  }
  static async saveLoyaltyTier(req, res, next) {
    try { return ok(res, await CrmService.saveLoyaltyTier(req.body, req.user, req)); } catch (e) { return next(e); }
  }
  static async listTemplates(req, res, next) {
    try { return ok(res, await CrmService.listAutomationTemplates(req.user)); } catch (e) { return next(e); }
  }
  static async updateTemplate(req, res, next) {
    try { return ok(res, await CrmService.updateAutomationTemplate(req.params.eventKey, req.body, req.user, req)); } catch (e) { return next(e); }
  }
  static async triggerAutomation(req, res, next) {
    try { return ok(res, await CrmService.triggerAutomationEvent(req.body, req.user)); } catch (e) { return next(e); }
  }
  static async getReport(req, res, next) {
    try { return ok(res, await CrmService.generateReport(req.query, req.user)); } catch (e) { return next(e); }
  }
  static async exportReport(req, res, next) {
    try {
      const out = await CrmService.exportReport(req.query, req.user, req);
      const { buildContentDisposition } = require('../../core/utils/downloadFilename');
      res.setHeader('Content-Type', out.contentType);
      res.setHeader('Content-Disposition', buildContentDisposition(out.filename, false));
      return res.status(200).send(out.buffer);
    } catch (e) {
      return next(e);
    }
  }
}

module.exports = CrmController;
