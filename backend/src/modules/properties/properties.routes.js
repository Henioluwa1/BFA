const express = require('express');
const PropertiesController = require('./properties.controller');
const PropertySubmissionsController = require('./propertySubmissions.controller');
const { requireRoles } = require('../../core/middleware/authContext');

const router = express.Router();

// Dual-Review Property & Apartment Governance & Submissions Routes
router.get('/submissions', requireRoles('ADMIN', 'OWNER', 'OPERATIONS_MANAGER', 'MANAGER', 'SUPER_ADMIN'), PropertySubmissionsController.list);
router.post('/submissions', requireRoles('ADMIN', 'MANAGER'), PropertySubmissionsController.create);
router.get('/submissions/:id', requireRoles('ADMIN', 'OWNER', 'OPERATIONS_MANAGER', 'MANAGER', 'SUPER_ADMIN'), PropertySubmissionsController.getById);
router.get('/submissions/:id/document', requireRoles('ADMIN', 'OWNER', 'OPERATIONS_MANAGER', 'MANAGER', 'SUPER_ADMIN'), PropertySubmissionsController.getDocument);
router.get('/submissions/:id/pdf', requireRoles('ADMIN', 'OWNER', 'OPERATIONS_MANAGER', 'MANAGER', 'SUPER_ADMIN'), PropertySubmissionsController.downloadPdf);
router.post('/submissions/:id/review', requireRoles('OWNER', 'OPERATIONS_MANAGER', 'ADMIN'), PropertySubmissionsController.review);
router.post('/submissions/:id/publish', requireRoles('MANAGER'), PropertySubmissionsController.publish);

// Property assignments are centrally administered; assignments grant access, not ownership.
router.get('/assignments', requireRoles('ADMIN'), PropertiesController.listAssignments);
router.post('/assignments', requireRoles('ADMIN'), PropertiesController.assignUser);
router.delete('/assignments/:userId/:propertyId', requireRoles('ADMIN'), PropertiesController.removeUserAssignment);
router.get('/deletion-requests', requireRoles('OWNER', 'MANAGER'), PropertiesController.listDeletionRequests);

// Media Gallery Routes
router.post('/:id/media', requireRoles('ADMIN', 'MANAGER'), PropertiesController.uploadMedia);
router.get('/:id/media', PropertiesController.getMedia);
router.patch('/:id/media/:mediaId/cover', requireRoles('ADMIN', 'MANAGER'), PropertiesController.setCover);
router.put('/:id/media/reorder', requireRoles('ADMIN', 'MANAGER'), PropertiesController.reorderMedia);
router.patch('/:id/media/:mediaId/publish', requireRoles('ADMIN', 'OWNER'), PropertiesController.publishMedia);
router.patch('/:id/featured-hero', requireRoles('ADMIN', 'OWNER', 'OPERATIONS_MANAGER'), PropertiesController.setFeaturedHero);
router.delete('/:id/media/:mediaId', requireRoles('ADMIN', 'MANAGER'), PropertiesController.deleteMedia);

router.get('/', PropertiesController.getAll);
router.get('/:id', PropertiesController.getById);
router.get('/:id/hierarchy', PropertiesController.getHierarchy);
router.get('/:id/apartments', PropertiesController.getApartments);

// Dynamic Building Amenities Routes (Max 7)
router.post('/:id/amenities', requireRoles('ADMIN', 'MANAGER'), PropertiesController.createAmenities);
router.get('/:id/amenities', PropertiesController.getAmenities);

// Operational creation and modification routes
router.post('/', requireRoles('MANAGER'), PropertiesController.create);
router.put('/:id', requireRoles('OPERATIONS_MANAGER', 'MANAGER'), PropertiesController.update);
router.patch('/:id/status', requireRoles('ADMIN', 'OWNER', 'OPERATIONS_MANAGER', 'MANAGER'), PropertiesController.updateStatus);
router.post('/:id/submit-approval', requireRoles('MANAGER'), PropertiesController.submitForApproval);
router.post('/:id/deletion-request', requireRoles('OWNER'), PropertiesController.requestDeletion);
router.post('/deletion-requests/:requestId/review', requireRoles('MANAGER'), PropertiesController.reviewDeletionRequest);
router.delete('/:id', requireRoles('ADMIN', 'OWNER', 'MANAGER', 'SUPER_ADMIN'), PropertiesController.archiveOrDelete);

module.exports = router;
