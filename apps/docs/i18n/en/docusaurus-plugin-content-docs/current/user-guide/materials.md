---
title: Material Search
description: Search the material library by code, name or manufacturer PN, view a material's normalized parameters and PN aliases, and the entry to the material data governance page
sidebar_position: 6
---

import { AppLink } from '@site/src/components/AppLink';

## Search {#search}

The <AppLink to="/materials">Material Search</AppLink> page finds materials in the material library. You can filter by material code, standard name, manufacturer, manufacturer PN and default package. Keywords support fuzzy matching, and the list is paginated. The "Data governance and categories" button at the top opens the [Material data governance](/user-guide/material-governance) page: completeness scores, merging duplicates, categories and manufacturers, and submitting and deciding change requests.

The material library is open to all signed-in users and is the data source for candidate matching. **For a material that does not match, check here first whether it is in the library.**

## Material detail {#detail}

Click a row to open the detail page:

| Section | Content |
| --- | --- |
| Master record | Material code, standard name, category, manufacturer, manufacturer PN, default package and lifecycle status |
| Normalized parameters | The normalized values and units of parameters such as resistance, capacitance, inductance, tolerance, voltage rating, power and operating temperature |
| PN aliases | Other ways this material is written in the documents of different customers or vendors. The more aliases there are, the more easily fuzzy matching hits |
| Source | Which import job wrote the material, and whether it is valid |

"Request a change" and "Request deactivation" in the header open the [new change request](/user-guide/material-governance#request-submit) dialog on the governance page with this material, its fields prefilled with the current values. Use them when your account does not hold "Materials: edit" or when an approval trail is wanted; somebody else decides.

## Where materials come from {#source}

Materials are imported by administrators or Material Engineers through [Import Jobs](/user-guide/admin#import-jobs) in the administration pages (or with the command line `pnpm import:materials:fast`). This is also idempotent by file hash. The indexes used by the matching engine (parameter signature, PN, package) are built during the import.

## FAQ {#faq}

- **Cannot find a material you just imported?** Open the import job detail and confirm that the job status is "Completed", then check the row count in the committed statistics.
- **The material clearly exists but is not a candidate?** Open its detail and check whether the manufacturer PN is consistent with the way the customer writes it, and whether aliases are missing. When the parameters are written very differently, consider adding a regex operator or a truth table entry in the Rule Center.
