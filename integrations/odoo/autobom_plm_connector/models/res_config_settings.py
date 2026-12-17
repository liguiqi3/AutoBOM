# -*- coding: utf-8 -*-
from odoo import fields, models


class ResConfigSettings(models.TransientModel):
    _inherit = "res.config.settings"

    autobom_base_url = fields.Char(
        string="AutoBOM Server URL",
        config_parameter="autobom.base_url",
        default="https://autobom.example.com",
        help="Base URL of your AutoBOM instance (without trailing slash).",
    )
    autobom_api_key = fields.Char(
        string="AutoBOM API Key",
        config_parameter="autobom.api_key",
        help="API Key issued in AutoBOM /admin/integrations (requires boms:write and boms:read scopes).",
    )
    autobom_customer_code = fields.Char(
        string="Default AutoBOM Customer Code",
        config_parameter="autobom.customer_code",
        help="Customer code in AutoBOM used for customer-specific truth tables and matching profiles.",
    )
    autobom_auto_create_products = fields.Boolean(
        string="Auto-create Standardized Products",
        config_parameter="autobom.auto_create_products",
        default=True,
        help="Automatically create missing product.product records using AutoBOM materialCode as default_code.",
    )
