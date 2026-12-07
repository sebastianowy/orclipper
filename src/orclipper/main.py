from fastapi import FastAPI

from . import notifications, preview, printer, projects_queue, slicing, web

app = FastAPI()
app.include_router(web.router)
app.include_router(preview.router)
app.include_router(slicing.router)
app.include_router(printer.router)
app.include_router(projects_queue.router)
app.include_router(notifications.router)
