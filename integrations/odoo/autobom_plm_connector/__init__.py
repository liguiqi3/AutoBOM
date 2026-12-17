# -*- coding: utf-8 -*-
from . import models

# 清单里的 post_init_hook 按包模块的属性名找函数，所以要在这里露出来
from .hooks import post_init_hook
