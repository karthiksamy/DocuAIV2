import sys
try:
    from llama_index.core.node_parser import SentenceSplitter
    from llama_index.core.schema import Document
    splitter = SentenceSplitter(chunk_size=1000, chunk_overlap=200)
    nodes = splitter.get_nodes_from_documents([Document(text="This is a test document. " * 100)])
    print(f"Number of nodes: {len(nodes)}")
    if nodes:
        print(f"First node text: {nodes[0].text[:100]}...")
except Exception as e:
    print(f"Error: {e}")
