const PropertiesService = require('./properties.service');
const ApiResponse = require('../../utils/apiResponse');

class PropertiesController {
  static async listAssignments(req, res, next) {
    try {
      const data = await PropertiesService.listPropertyAssignments();
      return ApiResponse.success(res, { message: 'Property assignments retrieved.', data });
    } catch (err) {
      next(err);
    }
  }

  static async assignUser(req, res, next) {
    try {
      const data = await PropertiesService.assignUserToProperty(req.body || {}, req.user, req);
      return ApiResponse.success(res, { message: 'User assigned to property.', data });
    } catch (err) {
      next(err);
    }
  }

  static async removeUserAssignment(req, res, next) {
    try {
      const data = await PropertiesService.removeUserPropertyAssignment(
        req.params.userId, req.params.propertyId, req.user, req
      );
      return ApiResponse.success(res, { message: 'Property assignment removed.', data });
    } catch (err) {
      next(err);
    }
  }

  static async getAll(req, res, next) {
    try {
      const properties = await PropertiesService.listProperties({
        search: req.query.q || req.query.search,
        status: req.query.status,
        user: req.user,
      });
      return ApiResponse.success(res, {
        message: 'Properties retrieved successfully',
        data: properties,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getById(req, res, next) {
    try {
      const property = await PropertiesService.getPropertyById(req.params.id, req.user);
      return ApiResponse.success(res, {
        message: 'Property details retrieved successfully',
        data: property,
      });
    } catch (err) {
      next(err);
    }
  }

  static async create(req, res, next) {
    try {
      const property = await PropertiesService.createProperty(req.body, req.user, req);
      return ApiResponse.created(res, {
        message: 'Property created successfully',
        data: property,
      });
    } catch (err) {
      next(err);
    }
  }

  static async update(req, res, next) {
    try {
      const property = await PropertiesService.updateProperty(req.params.id, req.body, req.user, req);
      return ApiResponse.success(res, {
        message: 'Property updated successfully',
        data: property,
      });
    } catch (err) {
      next(err);
    }
  }

  static async updateStatus(req, res, next) {
    try {
      const property = await PropertiesService.updatePropertyStatus(req.params.id, req.body.status, req.user, req);
      return ApiResponse.success(res, {
        message: 'Property status updated successfully',
        data: property,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getApartments(req, res, next) {
    try {
      const apartments = await PropertiesService.getPropertyApartments(req.params.id, req.user);
      return ApiResponse.success(res, {
        message: 'Property apartments retrieved successfully',
        data: apartments,
      });
    } catch (err) {
      next(err);
    }
  }

  static async uploadMedia(req, res, next) {
    try {
      const mediaItems = req.body.images || req.body.media || req.body.mediaItems || req.body;
      const result = await PropertiesService.uploadPropertyMedia(
        parseInt(req.params.id, 10),
        mediaItems,
        req.user,
        req
      );
      return ApiResponse.created(res, {
        message: 'Property media uploaded successfully',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getMedia(req, res, next) {
    try {
      const media = await PropertiesService.getPropertyMedia(
        parseInt(req.params.id, 10),
        req.user
      );
      return ApiResponse.success(res, {
        message: 'Property media retrieved',
        data: media,
      });
    } catch (err) {
      next(err);
    }
  }

  static async setCover(req, res, next) {
    try {
      const result = await PropertiesService.setCoverImage(
        parseInt(req.params.id, 10),
        parseInt(req.params.mediaId, 10),
        req.user,
        req
      );
      return ApiResponse.success(res, result);
    } catch (err) {
      next(err);
    }
  }

  static async reorderMedia(req, res, next) {
    try {
      const result = await PropertiesService.reorderPropertyMedia(
        parseInt(req.params.id, 10),
        req.body.orderList || req.body,
        req.user,
        req
      );
      return ApiResponse.success(res, {
        message: 'Media reordered successfully',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async publishMedia(req, res, next) {
    try {
      const result = await PropertiesService.publishPropertyMedia(
        parseInt(req.params.id, 10),
        parseInt(req.params.mediaId, 10),
        req.body.isPublished !== undefined ? req.body.isPublished : true,
        req.user,
        req
      );
      return ApiResponse.success(res, result);
    } catch (err) {
      next(err);
    }
  }

  static async deleteMedia(req, res, next) {
    try {
      const result = await PropertiesService.deletePropertyMedia(
        parseInt(req.params.id, 10),
        parseInt(req.params.mediaId, 10),
        req.user,
        req
      );
      return ApiResponse.success(res, result);
    } catch (err) {
      next(err);
    }
  }

  static async getHierarchy(req, res, next) {
    try {
      const hierarchy = await PropertiesService.getPropertyHierarchy(
        parseInt(req.params.id, 10),
        req.user
      );
      return ApiResponse.success(res, {
        message: 'Property hierarchy retrieved successfully',
        data: hierarchy,
      });
    } catch (err) {
      next(err);
    }
  }

  static async submitForApproval(req, res, next) {
    try {
      const result = await PropertiesService.submitForApproval(
        parseInt(req.params.id, 10),
        req.user,
        req
      );
      return ApiResponse.success(res, {
        message: 'Property submitted for executive approval successfully',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async createAmenities(req, res, next) {
    try {
      const amenitiesList = req.body.amenities || req.body;
      const result = await PropertiesService.savePropertyAmenities(
        parseInt(req.params.id, 10),
        amenitiesList,
        req.user,
        req
      );
      return ApiResponse.success(res, {
        message: 'Building amenities saved successfully',
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  static async getAmenities(req, res, next) {
    try {
      const amenities = await PropertiesService.getPropertyAmenities(parseInt(req.params.id, 10), req.user);
      return ApiResponse.success(res, {
        message: 'Building amenities retrieved successfully',
        data: amenities,
      });
    } catch (err) {
      next(err);
    }
  }
  static async archiveOrDelete(req, res, next) {
    try {
      const mode = req.query.mode === 'delete' ? 'delete' : 'archive';
      const result = await PropertiesService.archiveOrDeleteProperty(
        req.params.id,
        req.user,
        req,
        { mode }
      );
      return ApiResponse.success(res, {
        message: result.message,
        data: result.data,
        action: result.action,
      });
    } catch (err) {
      next(err);
    }
  }

  static async requestDeletion(req, res, next) {
    try {
      const data = await PropertiesService.requestPropertyDeletion(
        parseInt(req.params.id, 10), req.body || {}, req.user, req
      );
      return ApiResponse.created(res, {
        message: 'Property deletion request sent to the assigned Property Manager.',
        data,
      });
    } catch (err) {
      next(err);
    }
  }

  static async listDeletionRequests(req, res, next) {
    try {
      const data = await PropertiesService.listPropertyDeletionRequests(req.user);
      return ApiResponse.success(res, { message: 'Property deletion requests retrieved.', data });
    } catch (err) {
      next(err);
    }
  }

  static async reviewDeletionRequest(req, res, next) {
    try {
      const data = await PropertiesService.reviewPropertyDeletionRequest(
        parseInt(req.params.requestId, 10), req.body || {}, req.user, req
      );
      return ApiResponse.success(res, { message: 'Property deletion request reviewed.', data });
    } catch (err) {
      next(err);
    }
  }

  static async setFeaturedHero(req, res, next) {
    try {
      const pool = require('../../db/pool');
      const AuditService = require('../../core/audit/audit.service');
      const propId = parseInt(req.params.id, 10);
      const rows = await pool.query('SELECT id, name, status, approval_status FROM properties WHERE id = ?', [propId]);
      if (!rows.length) {
        return res.status(404).json({ success: false, error: { code: 'NOT_FOUND', message: `Property #${propId} not found.` } });
      }
      await PropertiesService.validatePropertyScope(req.user, propId);
      if (rows[0].status !== 'ACTIVE' || rows[0].approval_status !== 'PUBLISHED') {
        return res.status(409).json({ success: false, error: { code: 'CONFLICT', message: 'Only an actively published property can be selected as the homepage hero.' } });
      }
      await pool.query('UPDATE properties SET is_featured_hero = (id = ?), updated_at = CURRENT_TIMESTAMP', [propId]);
      await AuditService.record({
        req,
        actorId: req.user.id,
        actorEmail: req.user.email,
        actorRole: req.user.role,
        action: 'PROPERTY_FEATURED_HERO_SET',
        entityType: 'property',
        entityId: propId,
        newValues: { featuredHeroPropertyId: propId, name: rows[0].name },
      }).catch(() => {});
      return ApiResponse.success(res, {
        message: `'${rows[0].name}' is now the featured homepage hero property.`,
        data: { id: propId, is_featured_hero: true },
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = PropertiesController;
