"""Launch only the stand-alone, synthetic demonstration on loopback."""
import sys
sys.dont_write_bytecode=True
import uvicorn

if __name__=="__main__":
    from backend.dialogue import use_local_config
    use_local_config()
from backend.app import app

if __name__=="__main__":
    uvicorn.run(app,host="127.0.0.1",port=8045,workers=1,access_log=False,ws="none",proxy_headers=False,limit_concurrency=48)
