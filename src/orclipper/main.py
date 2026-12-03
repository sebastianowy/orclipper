from fastapi import FastAPI

from . import preview, printer, slicing, web

app = FastAPI()
app.include_router(web.router)
app.include_router(preview.router)
app.include_router(slicing.router)
app.include_router(printer.router)
